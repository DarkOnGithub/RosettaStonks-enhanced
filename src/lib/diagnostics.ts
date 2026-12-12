export type TrackingKind = "path_score" | "path_step_score";
export type TrackingStatus = "pending" | "completed" | "failed";
export const TrackingDiagnosticsStorageKey = "tracking_diagnostics";

export interface TrackingEvent {
  requestId: string;
  kind: TrackingKind;
  timestamp: string;
  activityId: string | null;
  stepId: string | null;
  deltaTimeMs: number | null;
  scoreCorrect: number | null;
  scoreTotal: number | null;
  status: TrackingStatus;
  responseStatus: number | null;
  error: string | null;
}

const trackingFields = [
  "requestId",
  "kind",
  "timestamp",
  "activityId",
  "stepId",
  "deltaTimeMs",
  "scoreCorrect",
  "scoreTotal",
  "status",
  "responseStatus",
  "error",
] as const;

function parseNumber(value: string | null): number | null {
  if (value === null || value.trim() === "") return null;
  const parsed = Number(value.trim());
  return Number.isFinite(parsed) ? parsed : null;
}

function parseXmlNumber(body: unknown, tag: string): number | null {
  if (typeof body !== "string") return null;
  const escapedTag = tag.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
  const expression = new RegExp(
    `<(?:[\\w.-]+:)?${escapedTag}\\b[^>]*>([\\s\\S]*?)<\\/(?:[\\w.-]+:)?${escapedTag}\\s*>`,
    "i",
  );
  const match = expression.exec(body);
  return parseNumber(match?.[1] ?? null);
}

function timestampToIso(value: unknown): string | null {
  let milliseconds: number;
  if (typeof value === "number") {
    milliseconds = value;
  } else if (value instanceof Date) {
    milliseconds = value.getTime();
  } else if (typeof value === "string") {
    const parsed = Date.parse(value);
    if (!Number.isFinite(parsed)) return null;
    milliseconds = parsed;
  } else {
    return null;
  }

  if (!Number.isFinite(milliseconds)) return null;
  const date = new Date(milliseconds);
  return Number.isNaN(date.getTime()) ? null : date.toISOString();
}

function nullableSearchParam(url: URL, name: string): string | null {
  const value = url.searchParams.get(name);
  return value === null || value === "" ? null : value;
}

export function createTrackingEvent({
  requestId,
  url,
  timestamp,
  body,
}: {
  requestId: string;
  url: string;
  method: string;
  timestamp: number | string | Date;
  body: string | null | undefined;
}): TrackingEvent | null {
  if (typeof requestId !== "string" || typeof url !== "string") return null;

  let parsedUrl: URL;
  try {
    parsedUrl = new URL(url);
  } catch {
    return null;
  }

  let kind: TrackingKind | null = null;
  if (parsedUrl.pathname.endsWith("/path_scores")) kind = "path_score";
  else if (parsedUrl.pathname.endsWith("/path_step_scores")) {
    kind = "path_step_score";
  }
  if (kind === null) return null;

  const isoTimestamp = timestampToIso(timestamp);
  if (isoTimestamp === null) return null;

  return {
    requestId,
    kind,
    timestamp: isoTimestamp,
    activityId: nullableSearchParam(parsedUrl, "path_media_id"),
    stepId: nullableSearchParam(parsedUrl, "path_step_media_id"),
    deltaTimeMs: parseXmlNumber(body, "delta_time"),
    scoreCorrect: parseXmlNumber(body, "score_correct"),
    scoreTotal: parseXmlNumber(body, "number_of_challenges"),
    status: "pending",
    responseStatus: null,
    error: null,
  };
}

export function upsertTrackingEvent(
  events: TrackingEvent[],
  event: TrackingEvent,
  max = 200,
): TrackingEvent[] {
  const limit = Number.isFinite(max) ? Math.max(0, Math.floor(max)) : 200;
  const existingIndex = events.findIndex(
    (existing) => existing.requestId === event.requestId,
  );

  if (existingIndex >= 0) {
    const updated = events.slice(0, limit);
    if (existingIndex < updated.length) updated[existingIndex] = event;
    return updated;
  }

  return [event, ...events].slice(0, limit);
}

interface TrackingSummary {
  activityId: string;
  pathScores: number;
  stepScores: number;
  deltaTimeMs: number;
  scoreCorrect: number | null;
  scoreTotal: number | null;
  latestTimestamp: string;
}

function isLaterTimestamp(candidate: string, current: string): boolean {
  const candidateTime = Date.parse(candidate);
  const currentTime = Date.parse(current);
  if (Number.isFinite(candidateTime) && Number.isFinite(currentTime)) {
    return candidateTime > currentTime;
  }
  if (Number.isFinite(candidateTime)) return true;
  if (Number.isFinite(currentTime)) return false;
  return candidate > current;
}

export function summarizeTrackingEvents(
  events: TrackingEvent[],
): TrackingSummary[] {
  const summaries = new Map<string, TrackingSummary>();

  for (const event of events) {
    const activityId = event.activityId ?? "unknown";
    let summary = summaries.get(activityId);
    if (summary === undefined) {
      summary = {
        activityId,
        pathScores: 0,
        stepScores: 0,
        deltaTimeMs: 0,
        scoreCorrect: null,
        scoreTotal: null,
        latestTimestamp: event.timestamp,
      };
      summaries.set(activityId, summary);
    }

    if (event.kind === "path_score") summary.pathScores += 1;
    else summary.stepScores += 1;
    if (event.deltaTimeMs !== null) summary.deltaTimeMs += event.deltaTimeMs;
    if (isLaterTimestamp(event.timestamp, summary.latestTimestamp)) {
      summary.latestTimestamp = event.timestamp;
    }
    if (event.scoreCorrect !== null) {
      summary.scoreCorrect = (summary.scoreCorrect ?? 0) + event.scoreCorrect;
    }
    if (event.scoreTotal !== null) {
      summary.scoreTotal = (summary.scoreTotal ?? 0) + event.scoreTotal;
    }

  }

  return [...summaries.values()];
}

function modeledEvent(event: TrackingEvent): Record<string, unknown> {
  const result: Record<string, unknown> = {};
  for (const field of trackingFields) result[field] = event[field];
  return result;
}

function csvField(value: unknown): string {
  const text = value === null || value === undefined ? "" : String(value);
  return /[",\r\n]/.test(text) ? `"${text.replaceAll('"', '""')}"` : text;
}

export function trackingEventsToCsv(events: TrackingEvent[]): string {
  const header = trackingFields.join(",");
  const rows = events.map((event) =>
    trackingFields.map((field) => csvField(event[field])).join(",")
  );
  return [header, ...rows].join("\n");
}

export function trackingEventsToJson(events: TrackingEvent[]): string {
  return JSON.stringify(events.map(modeledEvent));
}
