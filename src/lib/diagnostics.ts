export type TrackingKind = "path_score" | "path_step_score";
export type TrackingStatus = "pending" | "completed" | "failed";
export const TrackingDiagnosticsStorageKey = "tracking_diagnostics";

export interface TrackingEvent {
  requestId: string;
  kind: TrackingKind;
  method?: string;
  operation?: string;
  timestamp: string;
  tabId?: number | null;
  activityId: string | null;
  stepId: string | null;
  course?: string | null;
  unitIndex?: string | null;
  lessonIndex?: string | null;
  pathType?: string | null;
  occurrence?: string | null;
  complete?: boolean | null;
  deltaTimeMs: number | null;
  scoreCorrect: number | null;
  scoreTotal: number | null;
  status: TrackingStatus;
  responseStatus: number | null;
  error: string | null;
}

interface ValidationDiagnostic {
  tabId: number;
  activityId: string | null;
  status: "running" | "succeeded" | "failed";
  error: string | null;
}

export interface TrackingExportBundle {
  schemaVersion: 2;
  requestLimit: 200;
  requestLogMayBeTruncated: boolean;
  requests: Array<Record<string, unknown>>;
  verifications: unknown[];
  validation: ValidationDiagnostic | null;
}

const trackingFields = [
  "requestId",
  "kind",
  "method",
  "operation",
  "timestamp",
  "tabId",
  "activityId",
  "stepId",
  "course",
  "unitIndex",
  "lessonIndex",
  "pathType",
  "occurrence",
  "complete",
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
function parseXmlText(body: unknown, tag: string): string | null {
  if (typeof body !== "string") return null;
  const escapedTag = tag.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
  const expression = new RegExp(
    `<(?:[\\w.-]+:)?${escapedTag}\\b[^>]*>([\\s\\S]*?)<\\/(?:[\\w.-]+:)?${escapedTag}\\s*>`,
    "i",
  );
  const value = expression.exec(body)?.[1].trim();
  return value === undefined || value === "" ? null : value;
}

function parseXmlBoolean(body: unknown, tag: string): boolean | null {
  if (typeof body !== "string") return null;
  const escapedTag = tag.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
  const expression = new RegExp(
    `<(?:[\\w.-]+:)?${escapedTag}\\b[^>]*>([\\s\\S]*?)<\\/(?:[\\w.-]+:)?${escapedTag}\\s*>`,
    "i",
  );
  const value = expression.exec(body)?.[1].trim().toLowerCase();
  if (value === "true" || value === "1") return true;
  if (value === "false" || value === "0") return false;
  return null;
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
  method,
  timestamp,
  body,
  tabId = null,
}: {
  requestId: string;
  url: string;
  method: string;
  timestamp: number | string | Date;
  body: string | null | undefined;
  tabId?: number | null;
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

  const requestMethod = method.toUpperCase();
  const operation = (
    nullableSearchParam(parsedUrl, "_method") ??
    nullableSearchParam(parsedUrl, "method") ??
    requestMethod
  ).toUpperCase();
  const field = (urlName: string, xmlName: string): string | null =>
    nullableSearchParam(parsedUrl, urlName) ?? parseXmlText(body, xmlName);

  return {
    requestId,
    kind,
    method: requestMethod,
    operation,
    timestamp: isoTimestamp,
    tabId: typeof tabId === "number" && Number.isFinite(tabId) ? tabId : null,
    activityId: nullableSearchParam(parsedUrl, "path_media_id"),
    stepId: nullableSearchParam(parsedUrl, "path_step_media_id"),
    course: field("course", "course"),
    unitIndex: field("unit_index", "unit_index"),
    lessonIndex: field("lesson_index", "lesson_index"),
    pathType: field("path_type", "path_type"),
    occurrence: field("occurrence", "occurrence"),
    complete: parseXmlBoolean(body, "complete"),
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

function summaryActivityKey(event: TrackingEvent): string {
  if (event.activityId !== null) return event.activityId;
  const scope = [
    event.course,
    event.unitIndex,
    event.lessonIndex,
    event.pathType,
    event.occurrence,
  ];
  if (scope.every((value) => typeof value === "string" && value !== "")) {
    return `scope:${JSON.stringify(scope)}`;
  }
  return "unknown";
}


export function summarizeTrackingEvents(
  events: TrackingEvent[],
): TrackingSummary[] {
  const summaries = new Map<string, TrackingSummary>();

  for (const event of events) {
    const operation = event.operation?.toUpperCase();
    if (operation !== undefined && operation !== "POST" && operation !== "PUT") {
      continue;
    }
    const activityId = summaryActivityKey(event);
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
  for (const field of trackingFields) result[field] = event[field] ?? null;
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

function modeledValidation(value: unknown): ValidationDiagnostic | null {
  if (value === null || typeof value !== "object" ||
    !("tabId" in value) || typeof value.tabId !== "number" || !Number.isSafeInteger(value.tabId) ||
    !("status" in value) ||
    (value.status !== "running" && value.status !== "succeeded" && value.status !== "failed")) {
    return null;
  }
  const path = "documentUrl" in value && typeof value.documentUrl === "string"
    ? URL.parse(value.documentUrl)?.pathname ?? ""
    : "";
  return {
    tabId: value.tabId,
    activityId: /\/PATH_(\d+)(?:\/|$)/u.exec(path)?.[1] ?? null,
    status: value.status,
    error: "error" in value && typeof value.error === "string" ? value.error : null,
  };
}

export function trackingEventsToJson(
  events: TrackingEvent[],
  verifications: unknown[] = [],
  validation: unknown = null,
): string {
  const bundle: TrackingExportBundle = {
    schemaVersion: 2,
    requestLimit: 200,
    requestLogMayBeTruncated: events.length >= 200,
    requests: events.map(modeledEvent),
    verifications,
    validation: modeledValidation(validation),
  };
  return JSON.stringify(bundle);
}
