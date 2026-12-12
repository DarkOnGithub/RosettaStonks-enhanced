import {
  PathScoreMaxAdditionalTimeMsPerIntent,
  PathScoreMaxDeltaTimeMs,
  pathScoreTimingLockName,
  rewritePathScoreXml,
} from "./path_score_time.ts";

export const PathScoreVerificationStorageKey = "rosettastonks_path_score_verifications";

export interface PathScoreActivityIdentity {
  course: string;
  unit_index: string;
  lesson_index: string;
  path_type: string;
  occurrence: string;
}

export interface PathScoreOtherActivityChange {
  identity: PathScoreActivityIdentity;
  beforeTotalTimeMs: number | null;
  afterTotalTimeMs: number | null;
}

export interface PathScoreVerification {
  activityId: string;
  lessonKey: string;
  timestamp: string;
  identity: PathScoreActivityIdentity;
  targetDeltaTimeMs: number;
  targetTotalTimeMs?: number;
  exercise?: PathScoreExerciseProgress;
  nativeDeltaTimeMs?: number;
  beforeTotalTimeMs: number | null;
  afterTotalTimeMs: number | null;
  observedDeltaTimeMs: number | null;
  otherActivityChanges: PathScoreOtherActivityChange[];
  status: "verified" | "mismatch" | "unavailable" | "failed";
  error: string | null;
}

export interface PathScoreVerificationStorage {
  getItem(key: string): string | null;
  setItem(key: string, value: string): void;
}

export interface PathScoreLockManager {
  request<T>(name: string, callback: () => Promise<T>): Promise<T>;
}

export interface PathScoreExerciseProgress {
  stepId: string;
  completedChallenges: number;
  totalChallenges: number;
  activityTotalChallenges?: number;
}

export interface PathScoreDistributionState {
  initialized: boolean;
  totalExercises: number;
  remainingExercises: number;
  remainingTimeMs: number;
  baselineTotalTimeMs: number | null;
  baselineCompletedChallenges: number | null;
  replayMode: boolean;
  timeRegression: boolean;
  refused: boolean;
  lastObservedTotalTimeMs: number | null;
  visitedGroups: Set<string>;
}

export function createPathScoreDistributionState(): PathScoreDistributionState {
  return {
    initialized: false,
    totalExercises: 0,
    remainingExercises: 0,
    remainingTimeMs: 0,
    baselineTotalTimeMs: null,
    baselineCompletedChallenges: null,
    replayMode: false,
    timeRegression: false,
    refused: false,
    lastObservedTotalTimeMs: null,
    visitedGroups: new Set<string>(),
  };
}


export interface VerifyPathScoreWriteOptions {
  request: Request;
  activityId: string;
  lessonKey: string;
  targetTotalTimeMs: number;
  distribution: PathScoreDistributionState;
  exercise: PathScoreExerciseProgress;
  fetch: (input: RequestInfo | URL, init?: RequestInit) => Promise<Response>;
  storage: PathScoreVerificationStorage;
  locks?: PathScoreLockManager;
  lockName?: string;
  requireLock?: boolean;
  shouldContinue?: () => boolean;
}

interface PathScoreSnapshot {
  rows: Map<string, PathScoreSnapshotRow>;
  selected: PathScoreSnapshotRow | null;
}

interface PathScoreSnapshotRow {
  identity: PathScoreActivityIdentity;
  totalTimeMs: number;
  completedChallenges: number | null;
  totalChallenges: number | null;
}

interface ReadResult {
  snapshot: PathScoreSnapshot | null;
  error: string | null;
}

interface BaseVerification {
  activityId: string;
  lessonKey: string;
  timestamp: string;
  identity: PathScoreActivityIdentity;
  targetDeltaTimeMs: number;
  targetTotalTimeMs: number;
  exercise: PathScoreExerciseProgress;
  nativeDeltaTimeMs?: number;
}

const IdentityFields = ["course", "unit_index", "lesson_index", "path_type", "occurrence"] as const;
const MaximumStoredVerifications = 50;

function identityKey(identity: PathScoreActivityIdentity): string {
  return JSON.stringify(IdentityFields.map((field) => identity[field]));
}

function errorMessage(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}

function readElementText(element: Element, field: string): string | null {
  for (let index = 0; index < element.children.length; index += 1) {
    const child = element.children[index];
    if ((child.localName ?? child.tagName).toLowerCase() === field) return child.textContent?.trim() ?? "";
  }
  return null;
}

function readIdentity(element: Element): PathScoreActivityIdentity | null {
  const values = IdentityFields.map((field) => readElementText(element, field));
  if (values.some((value) => value === null || value.length === 0)) return null;
  return {
    course: values[0] as string,
    unit_index: values[1] as string,
    lesson_index: values[2] as string,
    path_type: values[3] as string,
    occurrence: values[4] as string,
  };
}

function readNonnegativeInteger(element: Element, field: string): number | null {
  const value = readElementText(element, field);
  if (value === null || !/^\d+$/u.test(value)) return null;
  const parsed = Number(value);
  return Number.isSafeInteger(parsed) ? parsed : null;
}

function readTotalTime(element: Element): number {
  const value = readElementText(element, "total_time");
  if (value === null || !/^\d+$/u.test(value)) throw new Error("path_score has an invalid total_time");
  const total = Number(value);
  if (!Number.isSafeInteger(total)) throw new Error("path_score has an invalid total_time");
  return total;
}

function readRow(element: Element, rowIdentity: PathScoreActivityIdentity): PathScoreSnapshotRow {
  const correct = readNonnegativeInteger(element, "score_correct");
  const incorrect = readNonnegativeInteger(element, "score_incorrect");
  const skipped = readNonnegativeInteger(element, "score_skipped");
  const completedChallenges = correct !== null && incorrect !== null && skipped !== null
    ? correct + incorrect + skipped
    : null;
  return {
    identity: rowIdentity,
    totalTimeMs: readTotalTime(element),
    completedChallenges,
    totalChallenges: readNonnegativeInteger(element, "number_of_challenges"),
  };
}

function parseSnapshot(body: string, identity: PathScoreActivityIdentity): PathScoreSnapshot {
  if (typeof DOMParser === "undefined") throw new Error("DOMParser is unavailable");
  const document = new DOMParser().parseFromString(body, "text/xml");
  if (!document || document.documentElement === null || document.getElementsByTagName("parsererror").length > 0) {
    throw new Error("response is not valid XML");
  }
  const rootName = (document.documentElement.localName ?? document.documentElement.tagName).toLowerCase();
  if (rootName !== "path_scores") throw new Error("response does not contain path_scores");
  const rows = new Map<string, PathScoreSnapshotRow>();
  for (const element of Array.from(document.getElementsByTagName("path_score"))) {
    const rowIdentity = readIdentity(element);
    if (!rowIdentity) throw new Error("path_score has an invalid identity");
    const key = identityKey(rowIdentity);
    if (rows.has(key)) throw new Error("response contains duplicate path_score identities");
    rows.set(key, readRow(element, rowIdentity));
  }
  return { rows, selected: rows.get(identityKey(identity)) ?? null };
}

function buildReadRequest(request: Request): Request {
  const url = new URL(request.url);
  url.searchParams.delete("method");
  url.searchParams.delete("_method");
  url.searchParams.set("_method", "GET");
  return new Request(url, {
    method: "GET",
    headers: request.headers,
    credentials: request.credentials,
    mode: request.mode,
    cache: "no-store",
  });
}

async function readSnapshot(
  request: Request,
  identity: PathScoreActivityIdentity,
  fetch: (input: RequestInfo | URL, init?: RequestInit) => Promise<Response>,
): Promise<ReadResult> {
  try {
    const response = await fetch(buildReadRequest(request));
    if (!response.ok) throw new Error(`HTTP ${response.status}`);
    return { snapshot: parseSnapshot(await response.text(), identity), error: null };
  } catch (error) {
    return { snapshot: null, error: errorMessage(error) };
  }
}

function changedOtherActivities(
  before: PathScoreSnapshot,
  after: PathScoreSnapshot,
  selectedKey: string,
): PathScoreOtherActivityChange[] {
  const keys = new Set([...before.rows.keys(), ...after.rows.keys()]);
  const changes: PathScoreOtherActivityChange[] = [];
  for (const key of keys) {
    if (key === selectedKey) continue;
    const beforeRow = before.rows.get(key);
    const afterRow = after.rows.get(key);
    const beforeTotalTimeMs = beforeRow?.totalTimeMs ?? null;
    const afterTotalTimeMs = afterRow?.totalTimeMs ?? null;
    if (beforeRow && afterRow && beforeTotalTimeMs === afterTotalTimeMs) continue;
    changes.push({
      identity: (afterRow ?? beforeRow as PathScoreSnapshotRow).identity,
      beforeTotalTimeMs,
      afterTotalTimeMs,
    });
  }
  return changes;
}

function storeVerification(storage: PathScoreVerificationStorage, verification: PathScoreVerification): void {
  try {
    const raw = storage.getItem(PathScoreVerificationStorageKey);
    const parsed: unknown = raw ? JSON.parse(raw) : [];
    const records = Array.isArray(parsed) ? parsed.filter((value): value is PathScoreVerification =>
      typeof value === "object" && value !== null
    ) : [];
    records.push(verification);
    storage.setItem(PathScoreVerificationStorageKey, JSON.stringify(records.slice(-MaximumStoredVerifications)));
  } catch {
    // Diagnostic storage must never affect request delivery.
  }
}

function normalizedIdentity(request: Request): PathScoreActivityIdentity {
  const url = new URL(request.url);
  const values = IdentityFields.map((field) => url.searchParams.get(field) ?? "");
  return {
    course: values[0],
    unit_index: values[1],
    lesson_index: values[2],
    path_type: values[3],
    occurrence: values[4],
  };
}

function nativeDeltaTimeMs(body: string): number | null {
  const match = /<(?:[\w.-]+:)?delta_time\b[^>]*>\s*(\d+)\s*<\/(?:[\w.-]+:)?delta_time\s*>/iu.exec(body);
  if (!match) return null;
  const value = Number(match[1]);
  return Number.isSafeInteger(value) ? value : null;
}

function nativeChallengeCount(body: string): number | null {
  const fields = ["score_correct", "score_incorrect", "score_skipped"];
  const values = fields.map((field) => {
    const match = new RegExp(`<(?:[\\w.-]+:)?${field}\\b[^>]*>\\s*(\\d+)\\s*<\\/(?:[\\w.-]+:)?${field}\\s*>`, "iu").exec(body);
    return match === null ? null : Number(match[1]);
  });
  if (values.some((value) => value === null || !Number.isSafeInteger(value))) return null;
  return (values[0] as number) + (values[1] as number) + (values[2] as number);
}

function unavailable(
  storage: PathScoreVerificationStorage,
  base: BaseVerification,
  beforeTotalTimeMs: number | null,
  error: string,
): void {
  storeVerification(storage, {
    ...base,
    beforeTotalTimeMs,
    afterTotalTimeMs: null,
    observedDeltaTimeMs: null,
    otherActivityChanges: [],
    status: "unavailable",
    error,
  });
}

async function forwardOriginal(
  options: VerifyPathScoreWriteOptions,
  base: BaseVerification,
  beforeTotalTimeMs: number | null,
  reason: string,
): Promise<Response> {
  try {
    const response = await options.fetch(options.request);
    storeVerification(options.storage, {
      ...base,
      beforeTotalTimeMs,
      afterTotalTimeMs: null,
      observedDeltaTimeMs: null,
      otherActivityChanges: [],
      status: response.ok ? "unavailable" : "failed",
      error: response.ok ? reason : `HTTP ${response.status}`,
    });
    return response;
  } catch (error) {
    storeVerification(options.storage, {
      ...base,
      beforeTotalTimeMs,
      afterTotalTimeMs: null,
      observedDeltaTimeMs: null,
      otherActivityChanges: [],
      status: "failed",
      error: errorMessage(error),
    });
    throw error;
  }
}

function initializeDistribution(
  state: PathScoreDistributionState,
  targetTotalTimeMs: number,
  exercise: PathScoreExerciseProgress,
  before: PathScoreSnapshotRow | null,
  aggregateChallenges: number | null,
): void {
  const total = exercise.activityTotalChallenges ?? 0;
  const baselineChallenges = before?.completedChallenges ?? null;
  const replayMode = baselineChallenges !== null &&
    ((before?.totalChallenges !== null && baselineChallenges >= (before.totalChallenges as number)) ||
      (aggregateChallenges !== null && aggregateChallenges < baselineChallenges));
  const gap = before === null ? targetTotalTimeMs : Math.max(0, targetTotalTimeMs - before.totalTimeMs);
  state.totalExercises = total;
  state.remainingExercises = total <= 0
    ? 0
    : replayMode ? total : Math.max(1, total - (baselineChallenges ?? 0));
  state.remainingTimeMs = gap;
  state.refused = !Number.isSafeInteger(gap) || gap > PathScoreMaxAdditionalTimeMsPerIntent;
  state.baselineTotalTimeMs = before?.totalTimeMs ?? null;
  state.baselineCompletedChallenges = baselineChallenges;
  state.replayMode = replayMode;
  state.lastObservedTotalTimeMs = before?.totalTimeMs ?? null;
  state.initialized = true;
}

function consumeExerciseSlots(state: PathScoreDistributionState, count: number): void {
  if (count <= 0) return;
  state.remainingExercises = Math.max(0, state.remainingExercises - count);
}

function firstPositiveGroupCount(
  state: PathScoreDistributionState,
  exercise: PathScoreExerciseProgress,
  nativeDelta: number,
): number {
  if (nativeDelta <= 0 || exercise.stepId.length === 0 || exercise.totalChallenges <= 0) return 0;
  if (state.visitedGroups.has(exercise.stepId)) return 0;
  const activityTotal = exercise.activityTotalChallenges ?? state.totalExercises;
  if (activityTotal <= 0 || exercise.totalChallenges > activityTotal) return 0;
  state.visitedGroups.add(exercise.stepId);
  consumeExerciseSlots(state, exercise.totalChallenges);
  return exercise.totalChallenges;
}

function nextArtificialContribution(state: PathScoreDistributionState, count: number): number {
  if (count <= 0 || state.remainingTimeMs <= 0 || state.refused || state.timeRegression) return 0;
  const slots = state.remainingExercises + count;
  if (slots <= 0) return 0;
  const quotient = Math.floor(state.remainingTimeMs / slots);
  const remainder = state.remainingTimeMs % slots;
  const contribution = quotient * count + Math.min(remainder, count);
  return Number.isSafeInteger(contribution)
    ? Math.min(PathScoreMaxDeltaTimeMs, contribution)
    : 0;
}

async function verifyPathScoreWriteUnlocked(options: VerifyPathScoreWriteOptions): Promise<Response> {
  const identity = normalizedIdentity(options.request);
  let body: string;
  try {
    body = await options.request.clone().text();
  } catch (error) {
    const base: BaseVerification = {
      activityId: options.activityId,
      lessonKey: options.lessonKey,
      timestamp: new Date().toISOString(),
      identity,
      targetDeltaTimeMs: 0,
      targetTotalTimeMs: options.targetTotalTimeMs,
      exercise: options.exercise,
    };
    return await forwardOriginal(options, base, null, errorMessage(error));
  }
  const nativeDelta = nativeDeltaTimeMs(body);
  const base: BaseVerification = {
    activityId: options.activityId,
    lessonKey: options.lessonKey,
    timestamp: new Date().toISOString(),
    identity,
    targetDeltaTimeMs: nativeDelta ?? 0,
    targetTotalTimeMs: options.targetTotalTimeMs,
    exercise: options.exercise,
    nativeDeltaTimeMs: nativeDelta ?? undefined,
  };
  if (options.shouldContinue && !options.shouldContinue()) {
    return await forwardOriginal(options, base, null, "timing intent was cancelled");
  }
  const beforeResult = await readSnapshot(options.request, identity, options.fetch);
  const before = beforeResult.snapshot?.selected ?? null;
  if (beforeResult.error || nativeDelta === null) {
    if (!options.distribution.initialized) {
      initializeDistribution(
        options.distribution,
        options.targetTotalTimeMs,
        options.exercise,
        null,
        nativeChallengeCount(body),
      );
    }
    firstPositiveGroupCount(options.distribution, options.exercise, nativeDelta ?? 0);
    return await forwardOriginal(
      options,
      base,
      before?.totalTimeMs ?? null,
      beforeResult.error ?? "native path_score body has no valid delta_time",
    );
  }
  if (!options.distribution.initialized) {
    initializeDistribution(
      options.distribution,
      options.targetTotalTimeMs,
      options.exercise,
      before,
      nativeChallengeCount(body),
    );
  } else if (before !== null) {
    const previousObserved = options.distribution.lastObservedTotalTimeMs;
    if (previousObserved !== null && before.totalTimeMs < previousObserved) options.distribution.timeRegression = true;
    options.distribution.lastObservedTotalTimeMs = before.totalTimeMs;
    options.distribution.remainingTimeMs = Math.max(0, options.targetTotalTimeMs - before.totalTimeMs);
    if (options.distribution.remainingTimeMs > PathScoreMaxAdditionalTimeMsPerIntent) {
      options.distribution.refused = true;
    }
  }
  const contributionCount = firstPositiveGroupCount(options.distribution, options.exercise, nativeDelta);
  const candidate = nativeDelta > 0 && before !== null
    ? nextArtificialContribution(options.distribution, contributionCount)
    : 0;
  const requestedDelta = Math.max(nativeDelta, candidate);
  if (requestedDelta <= 0 || requestedDelta > PathScoreMaxDeltaTimeMs || before === null) {
    return await forwardOriginal(options, base, before?.totalTimeMs ?? null, before === null ? "path_score baseline is unavailable" : "no additional timing was due");
  }
  if (requestedDelta !== nativeDelta && options.shouldContinue && !options.shouldContinue()) {
    return await forwardOriginal(options, base, before.totalTimeMs, "timing intent was cancelled");
  }
  const rewritten = requestedDelta === nativeDelta ? body : rewritePathScoreXml(body, requestedDelta);
  if (rewritten === null) {
    return await forwardOriginal(options, base, before.totalTimeMs, "native path_score body could not be rewritten");
  }
  let response: Response;
  try {
    response = await options.fetch(rewritten === body ? options.request : new Request(options.request, { body: rewritten }));
  } catch (error) {
    storeVerification(options.storage, {
      ...base,
      targetDeltaTimeMs: requestedDelta,
      beforeTotalTimeMs: before.totalTimeMs,
      afterTotalTimeMs: null,
      observedDeltaTimeMs: null,
      otherActivityChanges: [],
      status: "failed",
      error: errorMessage(error),
    });
    throw error;
  }
  if (!response.ok) {
    storeVerification(options.storage, {
      ...base,
      targetDeltaTimeMs: requestedDelta,
      beforeTotalTimeMs: before.totalTimeMs,
      afterTotalTimeMs: null,
      observedDeltaTimeMs: null,
      otherActivityChanges: [],
      status: "failed",
      error: `HTTP ${response.status}`,
    });
    return response;
  }
  const afterResult = await readSnapshot(options.request, identity, options.fetch);
  const after = afterResult.snapshot?.selected ?? null;
  const observed = after && before ? after.totalTimeMs - before.totalTimeMs : null;
  const others = beforeResult.snapshot && afterResult.snapshot
    ? changedOtherActivities(beforeResult.snapshot, afterResult.snapshot, identityKey(identity))
    : [];
  const status: PathScoreVerification["status"] = afterResult.error || after === null
    ? "unavailable"
    : observed !== requestedDelta || others.length > 0 ? "mismatch" : "verified";
  let error: string | null = null;
  if (status !== "verified") {
    if (afterResult.error) error = afterResult.error;
    else if (after === null) error = "path_score record or total_time was not found";
    else if (observed !== requestedDelta) {
      error = `Saved activity time increased by ${String(observed)} ms; requested ${String(requestedDelta)} ms`;
    } else {
      error = "other path_score totals changed";
    }
  }
  if (after !== null) {
    if (
      options.distribution.lastObservedTotalTimeMs !== null &&
      after.totalTimeMs < options.distribution.lastObservedTotalTimeMs
    ) {
      options.distribution.timeRegression = true;
    }
    options.distribution.lastObservedTotalTimeMs = after.totalTimeMs;
    if (observed !== null && observed >= 0) {
      options.distribution.remainingTimeMs = Math.max(0, options.targetTotalTimeMs - after.totalTimeMs);
      if (options.distribution.remainingTimeMs > PathScoreMaxAdditionalTimeMsPerIntent) {
        options.distribution.refused = true;
      }
    }
  }
  storeVerification(options.storage, {
    ...base,
    targetDeltaTimeMs: requestedDelta,
    beforeTotalTimeMs: before.totalTimeMs,
    afterTotalTimeMs: after?.totalTimeMs ?? null,
    observedDeltaTimeMs: observed,
    otherActivityChanges: others,
    status,
    error,
  });
  return response;
}

export async function verifyPathScoreWrite(options: VerifyPathScoreWriteOptions): Promise<Response> {
  if (!options.requireLock) return await verifyPathScoreWriteUnlocked(options);
  const identity = normalizedIdentity(options.request);
  let nativeDelta = 0;
  try {
    nativeDelta = nativeDeltaTimeMs(await options.request.clone().text()) ?? 0;
  } catch {
    nativeDelta = 0;
  }
  const base: BaseVerification = {
    activityId: options.activityId,
    lessonKey: options.lessonKey,
    timestamp: new Date().toISOString(),
    identity,
    targetDeltaTimeMs: nativeDelta,
    targetTotalTimeMs: options.targetTotalTimeMs,
  };
  if (options.locks === undefined) return await forwardOriginal(options, base, null, "Web Locks are unavailable");
  const lockName = options.lockName ?? pathScoreTimingLockName(options.request.url, identity);
  let callbackEntered = false;
  try {
    return await options.locks.request(lockName, async () => {
      callbackEntered = true;
      return await verifyPathScoreWriteUnlocked({ ...options, requireLock: false });
    });
  } catch (error) {
    if (callbackEntered) throw error;
    return await forwardOriginal(options, base, null, errorMessage(error));
  }
}
