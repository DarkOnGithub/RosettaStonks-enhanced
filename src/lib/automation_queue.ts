import {
  AutomationLeaseStorageKey,
  AutomationMaxTargetTimeMs,
  AutomationPendingTargetStorageKey,
  ValidationLeaseStorageKey,
  isAutomationTarget,
  type AutomationTarget,
} from "./activity_automation.ts";
import {
  PathScorePayloadEnabledStorageKey,
  PathScorePendingTargetStorageKey,
} from "./path_score.ts";
import type { PathScoreActivityIdentity } from "./path_score_verification.ts";

export const AutomationQueueStorageKey = "rosettastonks_activity_automation_queue";
export const AutomationQueueErrorStorageKey = "rosettastonks_activity_automation_queue_error";
export const AutomationQueueSelectionStorageKey = "rosettastonks_activity_automation_queue_selection";

const TargetExpiryMs = 15 * 60_000;

export interface AutomationQueueItem {
  activityId: string;
  title: string;
  identity: PathScoreActivityIdentity;
  targetTotalTimeMs: number;
  /** Missing time when queued; used only for progress estimates. */
  expectedWaitMs?: number;
}

export interface AutomationQueueSelectionEntry {
  key: string;
  lessonLabel: string;
  item: AutomationQueueItem;
}

export interface AutomationQueueHost {
  storage: Pick<Storage, "getItem" | "setItem" | "removeItem">;
  now(): number;
  randomId(): string;
  preferContinue(): () => void;
  navigate(path: string): void;
  dispatchPrepared(): void;
  dispatchTopUpToggle(): void;
}

function isAutomationQueueItem(value: unknown): value is AutomationQueueItem {
  if (typeof value !== "object" || value === null) return false;
  const item = value as Partial<AutomationQueueItem>;
  if (typeof item.title !== "string" || item.title.length === 0) {
    return false;
  }
  const target: AutomationTarget = {
    activityId: item.activityId as string,
    identity: item.identity as PathScoreActivityIdentity,
    targetTotalTimeMs: item.targetTotalTimeMs as number,
    intentId: "queue-validation",
    expiresAt: 0,
  };
  return isAutomationTarget(target) && target.targetTotalTimeMs <= AutomationMaxTargetTimeMs;
}

export function isAutomationQueue(value: unknown): value is AutomationQueueItem[] {
  return Array.isArray(value) && value.every(isAutomationQueueItem);
}

function isAutomationQueueSelectionEntry(value: unknown): value is AutomationQueueSelectionEntry {
  if (typeof value !== "object" || value === null) return false;
  const entry = value as Partial<AutomationQueueSelectionEntry>;
  return typeof entry.key === "string" && entry.key.length > 0 &&
    typeof entry.lessonLabel === "string" && entry.lessonLabel.length > 0 &&
    isAutomationQueue([entry.item]);
}

export function normalizeAutomationQueueSelection(value: unknown): AutomationQueueSelectionEntry[] {
  if (!Array.isArray(value)) return [];
  const selection: AutomationQueueSelectionEntry[] = [];
  const keys = new Set<string>();
  for (const candidate of value) {
    if (!isAutomationQueueSelectionEntry(candidate) || keys.has(candidate.key)) continue;
    keys.add(candidate.key);
    selection.push(candidate);
  }
  return selection;
}

export function updateAutomationQueueSelection(
  current: unknown,
  key: string,
  entry: AutomationQueueSelectionEntry | null,
  selected: boolean,
): AutomationQueueSelectionEntry[] {
  const selection = normalizeAutomationQueueSelection(current);
  if (!selected) return selection.filter((candidate) => candidate.key !== key);
  if (entry === null || entry.key !== key || !isAutomationQueueSelectionEntry(entry)) return selection;
  if (selection.some((candidate) => candidate.key === key)) return selection;
  return [...selection, entry];
}

export function startAutomationQueue(host: AutomationQueueHost, value: unknown): void {
  if (!isAutomationQueue(value) || value.length === 0) {
    throw new Error("The activity automation queue is empty or invalid.");
  }
  if (host.storage.getItem(AutomationLeaseStorageKey) !== null) {
    throw new Error("Activity automation is already running. Stop it before starting a queue.");
  }
  if (host.storage.getItem(ValidationLeaseStorageKey) !== null) {
    throw new Error("Manual validation is running. Wait for it to finish before starting a queue.");
  }

  host.storage.setItem(AutomationQueueStorageKey, JSON.stringify(value));
  host.storage.removeItem(AutomationQueueErrorStorageKey);
  host.storage.setItem(PathScorePayloadEnabledStorageKey, "false");
  host.storage.removeItem(PathScorePendingTargetStorageKey);
  host.dispatchTopUpToggle();
  if (!advanceAutomationQueue(host)) {
    throw new Error(host.storage.getItem(AutomationQueueErrorStorageKey) ?? "Could not start the activity automation queue.");
  }
}


function failureMessage(title: string, cause: unknown): string {
  const detail = cause instanceof Error ? cause.message : String(cause);
  return `Could not start queued activity “${title}”: ${detail}`;
}

function clearFailedQueue(host: AutomationQueueHost, message: string): void {
  host.storage.removeItem(AutomationPendingTargetStorageKey);
  host.storage.removeItem(AutomationQueueStorageKey);
  host.storage.setItem(AutomationQueueErrorStorageKey, message);
}

/** Starts the next queued activity through the native SPA router. */
export function advanceAutomationQueue(host: AutomationQueueHost, completedActivityId: string | null = null): boolean {
  const raw = host.storage.getItem(AutomationQueueStorageKey);
  let parsed: unknown;
  try {
    parsed = raw === null ? [] : JSON.parse(raw);
  } catch {
    parsed = null;
  }
  if (!isAutomationQueue(parsed)) {
    host.storage.removeItem(AutomationQueueStorageKey);
    host.storage.setItem(AutomationQueueErrorStorageKey, "The activity automation queue was invalid and has been cleared.");
    return false;
  }
  // A queued duplicate of the activity that just completed would reopen it on its own pause screen.
  const pending = parsed.filter((item) => item.activityId !== completedActivityId);
  if (pending.length === 0) {
    host.storage.removeItem(AutomationQueueStorageKey);
    return false;
  }

  const [next, ...remaining] = pending;
  if (remaining.length === 0) host.storage.removeItem(AutomationQueueStorageKey);
  else host.storage.setItem(AutomationQueueStorageKey, JSON.stringify(remaining));

  const target: AutomationTarget = {
    activityId: next.activityId,
    identity: next.identity,
    targetTotalTimeMs: next.targetTotalTimeMs,
    intentId: host.randomId(),
    expiresAt: host.now() + TargetExpiryMs,
  };
  host.storage.setItem(AutomationPendingTargetStorageKey, JSON.stringify(target));

  let restoreContinue: () => void;
  try {
    restoreContinue = host.preferContinue();
  } catch (cause) {
    clearFailedQueue(host, failureMessage(next.title, cause));
    return false;
  }

  try {
    host.navigate(`/course/${encodeURIComponent(next.identity.course)}/PATH_${next.activityId}`);
  } catch (cause) {
    let restoreError: string | null = null;
    try {
      restoreContinue();
    } catch (restoreCause) {
      restoreError = restoreCause instanceof Error ? restoreCause.message : String(restoreCause);
    }
    const message = failureMessage(next.title, cause);
    clearFailedQueue(host, restoreError === null ? message : `${message} Continue preference cleanup failed: ${restoreError}`);
    return false;
  }

  try {
    host.dispatchPrepared();
  } catch (cause) {
    let restoreError: string | null = null;
    try {
      restoreContinue();
    } catch (restoreCause) {
      restoreError = restoreCause instanceof Error ? restoreCause.message : String(restoreCause);
    }
    const message = failureMessage(next.title, cause);
    clearFailedQueue(host, restoreError === null ? message : `${message} Continue preference cleanup failed: ${restoreError}`);
    return false;
  }
  return true;
}
