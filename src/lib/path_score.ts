import {
  createPathScoreDistributionState,
  verifyPathScoreWrite,
  type PathScoreActivityIdentity,
  type PathScoreExerciseProgress,
  type PathScoreLockManager,
  type PathScoreDistributionState,
} from "./path_score_verification.ts";
import { pathScoreTimingLockName } from "./path_score_time.ts";

export const PathScorePayloadEnabledStorageKey = "rosettastonks_path_score_enabled";
export const PathScorePayloadSettingStorageKey = "path_score_payload_modification_enabled";
export const PathScoreCurrentLessonStorageKey = "rosettastonks_path_score_current_lesson";
export const PathScorePendingTargetStorageKey = "rosettastonks_path_score_target";
export const PathScoreLessonCountsStorageKey = "rosettastonks_path_score_counts";
export const PathScoreToggleEvent = "rosettastonks:path-score-toggle";
export const PathScoreHookVersionKey = "__rosettastonks_path_score_hook_version__";
// Bump when injected behavior changes so an old open page cannot report ready.
export const PathScoreHookVersion = 4;
export const PathScoreDrainKey = "__rosettastonks_drain_path_score__";

const HookInstalledKey = "__rosettastonks_path_score_hook_installed__";
const IdentityFields = [
  "course",
  "unit_index",
  "lesson_index",
  "path_type",
  "occurrence",
] as const;

export interface PathScoreTimingTarget {
  lessonKey: string;
  activityId: string;
  identity: PathScoreActivityIdentity;
  targetTotalTimeMs: number;
  intentId: string;
  expiresAt: number;
}

export interface PathScoreHookStorage {
  getItem(key: string): string | null;
  setItem(key: string, value: string): void;
  removeItem(key: string): void;
}

type HistoryMethod = (data: unknown, title: string, url?: string | URL | null) => void;
type HookFetch = (input: RequestInfo | URL, init?: RequestInit) => Promise<Response>;
interface ParsedStepSubmission {
  exercise: PathScoreExerciseProgress;
  updatedAt: string;
}

export interface PathScoreHookHost {
  location: { href: string; pathname: string };
  sessionStorage: PathScoreHookStorage;
  history: { pushState: HistoryMethod; replaceState: HistoryMethod };
  fetch: HookFetch;
  navigator?: { locks?: PathScoreLockManager };
  addEventListener(type: string, listener: () => void): void;
}

function activityIdFromPath(pathname: string): string | null {
  return /(?:^|\/)PATH_(\d+)(?:\/|$)/iu.exec(pathname)?.[1] ?? null;
}

function identityFromUrl(url: URL): PathScoreActivityIdentity {
  return {
    course: url.searchParams.get("course") ?? "",
    unit_index: url.searchParams.get("unit_index") ?? "",
    lesson_index: url.searchParams.get("lesson_index") ?? "",
    path_type: url.searchParams.get("path_type") ?? "",
    occurrence: url.searchParams.get("occurrence") ?? "",
  };
}

function identityKey(identity: PathScoreActivityIdentity): string {
  return JSON.stringify(IdentityFields.map((field) => identity[field]));
}

function pathScoreRequest(
  input: RequestInfo | URL,
  init: RequestInit | undefined,
  baseUrl: string,
): {
  activityId: string | null;
  method: string;
  operation: string;
  identity: PathScoreActivityIdentity;
  kind: "aggregate" | "step";
} | null {
  try {
    const request = typeof Request !== "undefined" && input instanceof Request;
    const requestUrl = request ? input.url : input instanceof URL ? input.href : String(input);
    const url = new URL(requestUrl, baseUrl);
    const isAggregate = /\/path_scores\/?$/iu.test(url.pathname);
    const isStep = /\/path_step_scores\/?$/iu.test(url.pathname);
    if (url.hostname !== "tracking.rosettastone.com" || (!isAggregate && !isStep)) return null;
    const method = (init?.method ?? (request ? input.method : "GET")).toUpperCase();
    const operation = (url.searchParams.get("_method") ?? url.searchParams.get("method") ?? method).toUpperCase();
    return {
      activityId: activityIdFromPath(new URL(baseUrl).pathname),
      method,
      operation,
      identity: identityFromUrl(url),
      kind: isStep ? "step" : "aggregate",
    };
  } catch {
    return null;
  }
}

function xmlText(body: string, field: string): string | null {
  const match = new RegExp(`<(?:[\\w.-]+:)?${field}\\b[^>]*>\\s*([^<]*?)\\s*<\\/(?:[\\w.-]+:)?${field}\\s*>`, "iu").exec(body);
  return match?.[1] ?? null;
}

function exerciseFromStep(body: string): PathScoreExerciseProgress | null {
  const stepId = xmlText(body, "path_step_media_id");
  const total = xmlText(body, "number_of_challenges");
  const values = ["score_correct", "score_incorrect", "score_skipped"].map((field) => xmlText(body, field));
  if (stepId === null || total === null || values.some((value) => value === null)) return null;
  const completedChallenges = values.reduce((sum, value) => sum + Number(value), 0);
  const totalChallenges = Number(total);
  if (!Number.isSafeInteger(completedChallenges) || !Number.isSafeInteger(totalChallenges) ||
    completedChallenges < 0 || totalChallenges <= 0 || completedChallenges > totalChallenges) return null;
  return { stepId, completedChallenges, totalChallenges };
}

function updatedAtFromXml(body: string): string | null {
  const updatedAt = xmlText(body, "updated_at");
  return updatedAt === null || updatedAt.length === 0 ? null : updatedAt;
}

function aggregateChallengeCount(body: string): number | null {
  const value = xmlText(body, "number_of_challenges");
  if (value === null) return null;
  const count = Number(value);
  return Number.isSafeInteger(count) && count > 0 ? count : null;
}


function isValidIdentity(value: unknown): value is PathScoreActivityIdentity {
  if (typeof value !== "object" || value === null) return false;
  const identity = value as Partial<PathScoreActivityIdentity>;
  return typeof identity.course === "string" && identity.course.length > 0 &&
    typeof identity.unit_index === "string" && /^\d+$/u.test(identity.unit_index) &&
    typeof identity.lesson_index === "string" && /^\d+$/u.test(identity.lesson_index) &&
    typeof identity.path_type === "string" && identity.path_type.length > 0 &&
    typeof identity.occurrence === "string" && /^\d+$/u.test(identity.occurrence);
}

function isValidTarget(value: unknown): value is PathScoreTimingTarget {
  if (typeof value !== "object" || value === null) return false;
  const target = value as Partial<PathScoreTimingTarget>;
  return typeof target.lessonKey === "string" && target.lessonKey.length > 0 &&
    typeof target.activityId === "string" && /^\d+$/u.test(target.activityId) &&
    Number.isSafeInteger(Number(target.activityId)) && Number(target.activityId) > 0 &&
    isValidIdentity(target.identity) &&
    Number.isSafeInteger(target.targetTotalTimeMs) && (target.targetTotalTimeMs ?? 0) > 0 &&
    typeof target.intentId === "string" && target.intentId.length > 0 &&
    Number.isSafeInteger(target.expiresAt) && (target.expiresAt ?? 0) > Date.now();
}

export function installPathScoreHook(
  host: PathScoreHookHost = globalThis as unknown as PathScoreHookHost,
): void {
  const hostRecord = host as unknown as Record<string, unknown>;
  if (hostRecord[HookInstalledKey]) return;
  hostRecord[HookInstalledKey] = true;

  const originalFetch = host.fetch.bind(host);
  const originalPushState = host.history.pushState.bind(host.history);
  const originalReplaceState = host.history.replaceState.bind(host.history);
  const pendingByScope = new Map<string, Promise<void>>();
  const latestStepByScope = new Map<string, Promise<ParsedStepSubmission | null>>();
  const distributionByIntent = new Map<string, PathScoreDistributionState>();
  const cachedByContribution = new Map<string, Promise<Response>>();
  const cachedByRequest = new Map<string, Promise<Response>>();
  const inFlightByScope = new Map<string, Set<Promise<void>>>();
  let currentActivityId: string | null = null;
  let activeTarget: PathScoreTimingTarget | null = null;
  let drainingTarget: PathScoreTimingTarget | null = null;

  const isEnabled = (): boolean => {
    try {
      return host.sessionStorage.getItem(PathScorePayloadEnabledStorageKey) === "true";
    } catch {
      return false;
    }
  };

  const readPreparedTarget = (): PathScoreTimingTarget | null => {
    let rawTarget: string | null;
    try {
      rawTarget = host.sessionStorage.getItem(PathScorePendingTargetStorageKey);
    } catch {
      return null;
    }
    if (rawTarget === null) return null;
    try {
      const parsed: unknown = JSON.parse(rawTarget);
      if (!isValidTarget(parsed)) throw new Error("invalid target");
      return parsed;
    } catch {
      try {
        host.sessionStorage.removeItem(PathScorePendingTargetStorageKey);
      } catch {
        // Storage failures must not affect native request delivery.
      }
      return null;
    }
  };

  const consumePreparedTarget = (target: PathScoreTimingTarget): void => {
    try {
      const current = host.sessionStorage.getItem(PathScorePendingTargetStorageKey);
      if (current !== null && JSON.stringify(target) === current) host.sessionStorage.removeItem(PathScorePendingTargetStorageKey);
    } catch {
      // The in-memory target remains valid for this page lifetime.
    }
  };

  const incrementLessonCount = (lessonKey: string): void => {
    try {
      const rawCounts = host.sessionStorage.getItem(PathScoreLessonCountsStorageKey);
      const parsed: unknown = rawCounts ? JSON.parse(rawCounts) : {};
      const counts = typeof parsed === "object" && parsed !== null ? parsed as Record<string, unknown> : {};
      const previousCount = counts[lessonKey];
      const nextCount = typeof previousCount === "number" && Number.isSafeInteger(previousCount) ? previousCount + 1 : 1;
      host.sessionStorage.setItem(PathScoreLessonCountsStorageKey, JSON.stringify({ ...counts, [lessonKey]: nextCount }));
    } catch {
      // Request delivery must not depend on diagnostic storage.
    }
  };

  const synchronizeActivity = (): void => {
    const nextActivityId = activityIdFromPath(host.location.pathname);
    if (nextActivityId !== currentActivityId) {
      currentActivityId = nextActivityId;
      activeTarget = null;
      if (drainingTarget !== null && nextActivityId !== null &&
        nextActivityId !== drainingTarget.activityId) drainingTarget = null;
    }
    if (!isEnabled()) {
      activeTarget = null;
      drainingTarget = null;
      return;
    }
    if (nextActivityId === null) return;
    const prepared = readPreparedTarget();
    if (prepared === null || prepared.activityId !== nextActivityId) return;
    if (activeTarget?.intentId === prepared.intentId) return;
    activeTarget = prepared;
    if (drainingTarget !== null && drainingTarget.intentId !== prepared.intentId) drainingTarget = null;
    consumePreparedTarget(prepared);
  };

  host.history.pushState = function (data, title, url): void {
    originalPushState(data, title, url);
    synchronizeActivity();
  };
  host.history.replaceState = function (data, title, url): void {
    originalReplaceState(data, title, url);
    synchronizeActivity();
  };
  host.addEventListener("popstate", synchronizeActivity);
  host.addEventListener(PathScoreToggleEvent, synchronizeActivity);

  const sendNativeWrite = async (
    input: RequestInfo | URL,
    init: RequestInit | undefined,
    pathScore: NonNullable<ReturnType<typeof pathScoreRequest>>,
    scopeKey: string,
    target: PathScoreTimingTarget | null,
  ): Promise<Response> => {
    if (pathScore.kind === "step") {
      let request: Request;
      try {
        request = new Request(input, init);
      } catch {
        return originalFetch(input, init);
      }
      if (isValidIdentity(pathScore.identity)) {
        const parsePromise = request.clone().text().then((stepBody) => {
          const exercise = exerciseFromStep(stepBody);
          const updatedAt = updatedAtFromXml(stepBody);
          return exercise === null || updatedAt === null ? null : { exercise, updatedAt };
        }).catch(() => null);
        latestStepByScope.set(scopeKey, parsePromise);
      }
      return originalFetch(request);
    }
    let request: Request;
    let bodyPromise: Promise<string>;
    // Capture the step and queue position before either body parsing or a
    // later native submission can replace them.
    const stepSubmission = isValidIdentity(pathScore.identity) ? latestStepByScope.get(scopeKey) : undefined;
    const prior = pendingByScope.get(scopeKey);
    const completion = Promise.withResolvers<void>();
    pendingByScope.set(scopeKey, completion.promise);
    const release = (): void => {
      completion.resolve();
      if (pendingByScope.get(scopeKey) === completion.promise) pendingByScope.delete(scopeKey);
    };
    try {
      request = new Request(input, init);
      bodyPromise = request.clone().text();
    } catch {
      release();
      return originalFetch(input, init);
    }
    let body: string;
    try {
      body = await bodyPromise;
    } catch {
      release();
      return originalFetch(input, init);
    }
    const targetMatches = target !== null && target.activityId === pathScore.activityId &&
      identityKey(target.identity) === scopeKey && target.expiresAt > Date.now();
    const updatedAt = updatedAtFromXml(body);
    const metadata = stepSubmission === undefined ? null : await stepSubmission;
    const exercise = updatedAt === null || metadata?.updatedAt !== updatedAt ? null : metadata.exercise;
    const requestCacheKey = exercise === null ? null : `${scopeKey}\u0000${body}\u0000${exercise.stepId}`;
    const cachedRequest = requestCacheKey === null ? undefined : cachedByRequest.get(requestCacheKey);
    if (cachedRequest) {
      try {
        return (await cachedRequest).clone();
      } finally {
        release();
      }
    }
    const exerciseForWrite: PathScoreExerciseProgress = {
      stepId: exercise?.stepId ?? "",
      completedChallenges: exercise?.completedChallenges ?? 0,
      totalChallenges: exercise?.totalChallenges ?? 0,
      activityTotalChallenges: aggregateChallengeCount(body) ?? undefined,
    };
    if (target === null || !targetMatches || !isEnabled() || exercise === null) {
      const responsePromise = (async (): Promise<Response> => {
        if (prior) await prior;
        return await originalFetch(request);
      })();
      void responsePromise.then(release, release);
      return responsePromise;
    }
    const distribution = distributionByIntent.get(target.intentId) ?? createPathScoreDistributionState();
    distributionByIntent.set(target.intentId, distribution);
    const contributionKey = JSON.stringify([target.intentId, scopeKey, body, exerciseForWrite]);
    const cached = cachedByContribution.get(contributionKey);
    if (cached) {
      try {
        return (await cached).clone();
      } finally {
        release();
      }
    }
    const responsePromise = (async (): Promise<Response> => {
      if (prior) await prior;
      return await verifyPathScoreWrite({
        request,
        activityId: target.activityId,
        lessonKey: target.lessonKey,
        targetTotalTimeMs: target.targetTotalTimeMs,
        distribution,
        exercise: exerciseForWrite,
        fetch: originalFetch,
        storage: host.sessionStorage,
        locks: host.navigator?.locks,
        lockName: pathScoreTimingLockName(request.url, pathScore.identity),
        requireLock: true,
        shouldContinue: (): boolean => {
          synchronizeActivity();
          const currentIntent = currentActivityId === target.activityId &&
            activeTarget?.intentId === target.intentId;
          const drainingAtHome = currentActivityId === null && host.location.pathname === "/" &&
            drainingTarget?.intentId === target.intentId;
          return isEnabled() && (currentIntent || drainingAtHome) && target.expiresAt > Date.now();
        },
      });
    })();
    const cachedResponse = responsePromise.then((response) => response.clone());
    cachedByContribution.set(contributionKey, cachedResponse);
    if (requestCacheKey !== null) cachedByRequest.set(requestCacheKey, cachedResponse);
    void responsePromise.then(release, release);
    incrementLessonCount(target.lessonKey);
    void cachedResponse.catch(() => undefined);
    return responsePromise;
  };

  host.fetch = (input, init): Promise<Response> => {
    synchronizeActivity();
    const pathScore = pathScoreRequest(input, init, host.location.href);
    if (pathScore === null || pathScore.method !== "POST" ||
      (pathScore.operation !== "POST" && pathScore.operation !== "PUT")) {
      return originalFetch(input, init);
    }
    const scopeKey = identityKey(pathScore.identity);
    const response = sendNativeWrite(input, init, pathScore, scopeKey, activeTarget);
    const pending = response.then(() => undefined, () => undefined);
    const inFlight = inFlightByScope.get(scopeKey) ?? new Set<Promise<void>>();
    inFlight.add(pending);
    inFlightByScope.set(scopeKey, inFlight);
    void pending.then(() => {
      inFlight.delete(pending);
      if (inFlight.size === 0) inFlightByScope.delete(scopeKey);
    });
    return response;
  };

  hostRecord[PathScoreDrainKey] = async (identity: PathScoreActivityIdentity): Promise<void> => {
    const scopeKey = identityKey(identity);
    const target = activeTarget !== null && identityKey(activeTarget.identity) === scopeKey
      ? activeTarget
      : null;
    if (target !== null) drainingTarget = target;
    try {
      let inFlight = inFlightByScope.get(scopeKey);
      while (inFlight !== undefined && inFlight.size > 0) {
        await Promise.all(inFlight);
        inFlight = inFlightByScope.get(scopeKey);
      }
    } finally {
      if (drainingTarget === target) drainingTarget = null;
    }
  };

  synchronizeActivity();
  hostRecord[PathScoreHookVersionKey] = PathScoreHookVersion;
}
