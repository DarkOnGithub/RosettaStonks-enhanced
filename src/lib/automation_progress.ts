import { isAutomationActive, type AutomationStatus } from "./activity_automation.ts";

/** Wall-clock span of one run or queue, kept in the page's sessionStorage. */
export const AutomationSessionStorageKey = "rosettastonks_activity_automation_session";

export interface AutomationSession {
  startedAt: number;
  endedAt: number | null;
}

export interface QueuedWait {
  title: string;
  waitMs: number;
}

export interface AutomationProgress {
  /** Real wait left in the current activity; null until its baseline is read. */
  activityRemainingMs: number | null;
  /** Expected wait of the activities still queued after the current one. */
  queueRemainingMs: number;
  /** Current activity plus queue; null while the current baseline is unknown. */
  totalRemainingMs: number | null;
  /** Wall time since the run or queue started, pauses included. */
  sessionElapsedMs: number | null;
}

export function readAutomationSession(raw: string | null): AutomationSession | null {
  if (raw === null) return null;
  try {
    const value = JSON.parse(raw) as Partial<AutomationSession>;
    if (!Number.isSafeInteger(value.startedAt)) return null;
    if (value.endedAt !== null && !Number.isSafeInteger(value.endedAt)) return null;
    return { startedAt: value.startedAt!, endedAt: value.endedAt! };
  } catch {
    return null;
  }
}

/**
 * Opens a session when a run becomes active without one, keeps it open while a completed
 * run hands over to a queued activity, and closes it on any other terminal state.
 */
export function nextAutomationSession(
  session: AutomationSession | null,
  status: AutomationStatus,
  queuePending: boolean,
  now: number,
): AutomationSession | null {
  if (isAutomationActive(status)) {
    return session === null || session.endedAt !== null ? { startedAt: now, endedAt: null } : session;
  }
  if (session === null || session.endedAt !== null) return session;
  if (status.state === "completed" && queuePending) return session;
  return { ...session, endedAt: now };
}

/** Queue items carry the wait planned when they were queued; older items fall back to their full target. */
export function queuedWaitMs(item: { targetTotalTimeMs: number; expectedWaitMs?: number }): number {
  return Number.isSafeInteger(item.expectedWaitMs) && item.expectedWaitMs! >= 0
    ? item.expectedWaitMs!
    : item.targetTotalTimeMs;
}

export function summarizeAutomationProgress(
  status: AutomationStatus | null,
  queue: readonly QueuedWait[],
  session: AutomationSession | null,
  now: number,
): AutomationProgress {
  let activityRemainingMs: number | null = 0;
  if (isAutomationActive(status)) {
    activityRemainingMs = status!.recordedTimeMs === null
      ? null
      : Math.max(0, status!.durationMs - status!.elapsedMs);
  }
  const queueRemainingMs = queue.reduce((total, item) => total + item.waitMs, 0);
  return {
    activityRemainingMs,
    queueRemainingMs,
    totalRemainingMs: activityRemainingMs === null ? null : activityRemainingMs + queueRemainingMs,
    sessionElapsedMs: session === null ? null : Math.max(0, (session.endedAt ?? now) - session.startedAt),
  };
}

export function formatClock(milliseconds: number): string {
  const seconds = Math.ceil(Math.max(0, milliseconds) / 1000);
  const hours = Math.floor(seconds / 3600);
  const minutes = Math.floor((seconds % 3600) / 60);
  const rest = String(seconds % 60).padStart(2, "0");
  return hours > 0 ? `${hours}:${String(minutes).padStart(2, "0")}:${rest}` : `${minutes}:${rest}`;
}

export function formatTimeOfDay(timestamp: number): string {
  return new Date(timestamp).toLocaleTimeString([], { hour: "2-digit", minute: "2-digit" });
}
