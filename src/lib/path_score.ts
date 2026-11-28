export const PathScorePayloadEnabledStorageKey = "rosettastonks_path_score_enabled";
export const PathScorePayloadSettingStorageKey = "path_score_payload_modification_enabled";
export const PathScoreCurrentLessonStorageKey = "rosettastonks_path_score_current_lesson";
export const PathScorePendingTargetStorageKey = "rosettastonks_path_score_target";
export const PathScoreLessonCountsStorageKey = "rosettastonks_path_score_counts";
export const PathScoreSentKeyPrefix = "rosettastonks_path_score_sent:";
export const PathScoreToggleEvent = "rosettastonks:path-score-toggle";

const HookInstalledKey = "__rosettastonks_path_score_hook_installed__";

export interface PathScoreTimingTarget {
  lessonKey: string;
  deltaTimeMs: number;
  expiresAt: number;
}

export interface PathScoreHookStorage {
  getItem(key: string): string | null;
  setItem(key: string, value: string): void;
  removeItem(key: string): void;
}

type HistoryMethod = (data: unknown, title: string, url?: string | URL | null) => void;
type HookFetch = (input: RequestInfo | URL, init?: RequestInit) => Promise<Response>;

export interface PathScoreHookHost {
  location: { href: string; pathname: string };
  sessionStorage: PathScoreHookStorage;
  history: { pushState: HistoryMethod; replaceState: HistoryMethod };
  fetch: HookFetch;
  addEventListener(type: string, listener: () => void): void;
}

export function calculatePerActivityDeltaTimeMs(
  activityMinutes: readonly number[],
  variationFactor: number,
): number | null {
  if (
    activityMinutes.length === 0 ||
    !Number.isFinite(variationFactor) ||
    variationFactor < 0.95 ||
    variationFactor > 1.05 ||
    activityMinutes.some((minutes) => !Number.isFinite(minutes) || minutes <= 0)
  ) {
    return null;
  }

  const totalMinutes = activityMinutes.reduce((total, minutes) => total + minutes, 0);
  const perActivityMs = Math.round(
    (totalMinutes * 60_000 * variationFactor) / activityMinutes.length,
  );
  return Number.isSafeInteger(perActivityMs) && perActivityMs > 0 ? perActivityMs : null;
}

export function rewritePathScoreXml(body: string, deltaTimeMs: number): string | null {
  if (!Number.isSafeInteger(deltaTimeMs) || deltaTimeMs <= 0) return null;

  const match = /(<(?:[\w.-]+:)?delta_time\b[^>]*>)[\s\S]*?(<\/(?:[\w.-]+:)?delta_time\s*>)/i.exec(
    body,
  );
  if (!match || match.index === undefined) return null;

  const replacement = `${match[1]}${deltaTimeMs}${match[2]}`;
  return body.slice(0, match.index) + replacement + body.slice(match.index + match[0].length);
}

interface PendingPathScore {
  activityId: string;
  request: Request;
  body: string;
  target: PathScoreTimingTarget;
}

function activityIdFromPath(pathname: string): string | null {
  return /(?:^|\/)PATH_([A-Za-z0-9_-]+)(?:\/|$)/i.exec(pathname)?.[1] ?? null;
}

function pathScoreIdFromRequest(input: RequestInfo | URL, init?: RequestInit, baseUrl = "https://invalid.local/"):
  { activityId: string; method: string } | null {
  try {
    const inputIsRequest = typeof Request !== "undefined" && input instanceof Request;
    const requestUrl = inputIsRequest
      ? input.url
      : input instanceof URL
      ? input.href
      : String(input);
    const url = new URL(requestUrl, baseUrl);
    if (!/\/path_scores\/?$/i.test(url.pathname)) return null;

    const method = (init?.method ?? (inputIsRequest ? input.method : "GET")).toUpperCase();
    const activityId = activityIdFromPath(new URL(baseUrl).pathname);
    return activityId ? { activityId, method } : null;
  } catch {
    return null;
  }
}

function isValidTarget(value: unknown): value is PathScoreTimingTarget {
  if (typeof value !== "object" || value === null) return false;
  const target = value as Partial<PathScoreTimingTarget>;
  return typeof target.lessonKey === "string" && target.lessonKey.length > 0 &&
    Number.isSafeInteger(target.deltaTimeMs) && (target.deltaTimeMs ?? 0) > 0 &&
    Number.isFinite(target.expiresAt) && (target.expiresAt ?? 0) > Date.now();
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
  const sentInMemory = new Set<string>();
  const completedResponseByActivity = new Map<string, Promise<Response>>();
  let currentActivityId: string | null = null;
  let activeTarget: PathScoreTimingTarget | null = null;
  let pendingPathScore: PendingPathScore | null = null;

  const isEnabled = (): boolean => {
    try {
      return host.sessionStorage.getItem(PathScorePayloadEnabledStorageKey) === "true";
    } catch {
      return false;
    }
  };

  const isSent = (activityId: string): boolean => {
    if (sentInMemory.has(activityId)) return true;
    try {
      return host.sessionStorage.getItem(PathScoreSentKeyPrefix + activityId) === "true";
    } catch {
      return false;
    }
  };

  const readTarget = (): PathScoreTimingTarget | null => {
    try {
      const rawTarget = host.sessionStorage.getItem(PathScorePendingTargetStorageKey);
      host.sessionStorage.removeItem(PathScorePendingTargetStorageKey);
      if (!rawTarget) return null;
      const target: unknown = JSON.parse(rawTarget);
      return isValidTarget(target) ? target : null;
    } catch {
      return null;
    }
  };

  const markSent = (activityId: string): void => {
    sentInMemory.add(activityId);
    try {
      host.sessionStorage.setItem(PathScoreSentKeyPrefix + activityId, "true");
    } catch {
      // The in-memory guard still prevents duplicates for this page lifetime.
    }
  };

  const incrementLessonCount = (lessonKey: string): void => {
    try {
      const rawCounts = host.sessionStorage.getItem(PathScoreLessonCountsStorageKey);
      const parsed: unknown = rawCounts ? JSON.parse(rawCounts) : {};
      const counts = typeof parsed === "object" && parsed !== null
        ? parsed as Record<string, unknown>
        : {};
      const previousCount = counts[lessonKey];
      const nextCount = typeof previousCount === "number" && Number.isSafeInteger(previousCount)
        ? previousCount + 1
        : 1;
      host.sessionStorage.setItem(
        PathScoreLessonCountsStorageKey,
        JSON.stringify({ ...counts, [lessonKey]: nextCount }),
      );
    } catch {
      // Request delivery must not depend on diagnostic storage being available.
    }
  };

  const sendPendingPathScore = (forceUnmodified = false): void => {
    const pending = pendingPathScore;
    pendingPathScore = null;
    if (!pending || isSent(pending.activityId)) return;

    const rewrittenBody = !forceUnmodified && isEnabled()
      ? rewritePathScoreXml(pending.body, pending.target.deltaTimeMs)
      : null;
    const body = rewrittenBody ?? pending.body;
    markSent(pending.activityId);
    if (rewrittenBody !== null) incrementLessonCount(pending.target.lessonKey);

    try {
      const request = new Request(pending.request, {
        body,
        keepalive: true,
        signal: new AbortController().signal,
      });
      const response = originalFetch(request).then((value) => value.clone());
      completedResponseByActivity.set(pending.activityId, response);
      void response.catch(() => undefined);
    } catch {
      // Preserve score delivery if a browser rejects request cloning options.
      const response = originalFetch(pending.request).then((value) => value.clone());
      completedResponseByActivity.set(pending.activityId, response);
      void response.catch(() => undefined);
    }
  };

  const synchronizeActivity = (): void => {
    const nextActivityId = activityIdFromPath(host.location.pathname);
    const enabled = isEnabled();

    if (nextActivityId === currentActivityId) {
      if (!enabled && activeTarget !== null) {
        sendPendingPathScore(true);
        activeTarget = null;
      }
      return;
    }

    sendPendingPathScore();
    currentActivityId = nextActivityId;
    activeTarget = null;
    if (nextActivityId === null) {
      try {
        host.sessionStorage.setItem(PathScorePayloadEnabledStorageKey, "false");
      } catch {
        // The page hook remains inert without a pending target.
      }
      return;
    }
    if (!enabled || isSent(nextActivityId)) return;

    activeTarget = readTarget();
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
  host.addEventListener("pagehide", () => sendPendingPathScore());
  host.addEventListener(PathScoreToggleEvent, () => {
    synchronizeActivity();
    if (!isEnabled()) {
      sendPendingPathScore(true);
      activeTarget = null;
    }
  });

  host.fetch = async (input: RequestInfo | URL, init?: RequestInit): Promise<Response> => {
    synchronizeActivity();
    if (
      currentActivityId === null ||
      (activeTarget === null && !isSent(currentActivityId))
    ) {
      return originalFetch(input, init);
    }
    const pathScore = pathScoreIdFromRequest(input, init, host.location.href);
    if (!pathScore || pathScore.method !== "POST") return originalFetch(input, init);

    if (isEnabled() && isSent(pathScore.activityId)) {
      const cachedResponse = completedResponseByActivity.get(pathScore.activityId);
      return cachedResponse ? (await cachedResponse).clone() : new Response(null, { status: 200 });
    }

    if (!isEnabled() || activeTarget === null || pathScore.activityId !== currentActivityId) {
      return originalFetch(input, init);
    }

    let request: Request;
    let body: string;
    try {
      request = new Request(input, init);
      body = await request.clone().text();
    } catch {
      return originalFetch(input, init);
    }

    pendingPathScore = {
      activityId: pathScore.activityId,
      request,
      body,
      target: activeTarget,
    };
    return new Response(null, { status: 200 });
  };

  synchronizeActivity();
}
