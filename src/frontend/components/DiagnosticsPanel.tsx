import React, { JSX, useEffect, useState } from "react";
import {
  summarizeTrackingEvents,
  TrackingDiagnosticsStorageKey,
  TrackingEvent,
  trackingEventsToCsv,
  trackingEventsToJson,
} from "../../lib/diagnostics.ts";
import { getTab } from "../../lib/product.ts";
import {
  PathScoreVerificationStorageKey,
  type PathScoreVerification,
} from "../../lib/path_score_verification.ts";
import { validationJobStatusKey } from "../../lib/validation_job.ts";

const ActivityEstimatesStorageKey = "activity_time_estimates";

type VerificationIdentity = PathScoreVerification["identity"];

type PageVerificationRead =
  | { kind: "empty" }
  | { kind: "records"; value: unknown }
  | { kind: "error"; message: string };

function isNullableFiniteNumber(value: unknown): value is number | null {
  return value === null ||
    (typeof value === "number" && Number.isFinite(value));
}

function isVerificationIdentity(value: unknown): value is VerificationIdentity {
  if (value === null || typeof value !== "object") return false;
  const identity = value as Record<string, unknown>;
  return ["course", "unit_index", "lesson_index", "path_type", "occurrence"].every(
    (field) => typeof identity[field] === "string",
  );
}

function isPathScoreVerification(
  value: unknown,
): value is PathScoreVerification {
  if (value === null || typeof value !== "object") return false;
  return (
    "activityId" in value && typeof value.activityId === "string" &&
    "lessonKey" in value && typeof value.lessonKey === "string" &&
    "timestamp" in value && typeof value.timestamp === "string" &&
    !Number.isNaN(Date.parse(value.timestamp)) &&
    "identity" in value && isVerificationIdentity(value.identity) &&
    "targetDeltaTimeMs" in value &&
    typeof value.targetDeltaTimeMs === "number" &&
    Number.isFinite(value.targetDeltaTimeMs) &&
    "beforeTotalTimeMs" in value &&
    isNullableFiniteNumber(value.beforeTotalTimeMs) &&
    "afterTotalTimeMs" in value &&
    isNullableFiniteNumber(value.afterTotalTimeMs) &&
    "observedDeltaTimeMs" in value &&
    isNullableFiniteNumber(value.observedDeltaTimeMs) &&
    "otherActivityChanges" in value &&
    Array.isArray(value.otherActivityChanges) &&
    value.otherActivityChanges.every((change) => {
      if (change === null || typeof change !== "object") return false;
      return (
        "identity" in change && isVerificationIdentity(change.identity) &&
        "beforeTotalTimeMs" in change &&
        isNullableFiniteNumber(change.beforeTotalTimeMs) &&
        "afterTotalTimeMs" in change &&
        isNullableFiniteNumber(change.afterTotalTimeMs)
      );
    }) &&
    "status" in value &&
    (value.status === "verified" || value.status === "mismatch" ||
      value.status === "unavailable" || value.status === "failed") &&
    "error" in value &&
    (value.error === null || typeof value.error === "string")
  );
}

function readVerifications(value: unknown): PathScoreVerification[] {
  if (!Array.isArray(value)) {
    throw new Error("Persisted activity time has an invalid record list.");
  }
  const invalidIndex = value.findIndex((record) => !isPathScoreVerification(record));
  if (invalidIndex !== -1) {
    throw new Error(
      `Persisted activity time record ${invalidIndex + 1} has an invalid shape.`,
    );
  }
  return value
    .slice()
    .sort((left, right) => Date.parse(right.timestamp) - Date.parse(left.timestamp))
    .slice(0, 50);
}

function formatVerificationMinutes(value: number | null): string {
  return value === null ? "—" : (value / 60_000).toFixed(1);
}

function formatVerificationIdentity(identity: VerificationIdentity): string {
  return `${identity.course} / unit ${identity.unit_index} / lesson ${identity.lesson_index} / ${identity.path_type} / occurrence ${identity.occurrence}`;
}

function formatOtherActivityChanges(
  changes: PathScoreVerification["otherActivityChanges"],
): string {
  if (changes.length === 0) return "None";
  return changes
    .map((change) => {
      const before = formatVerificationMinutes(change.beforeTotalTimeMs);
      const after = formatVerificationMinutes(change.afterTotalTimeMs);
      return `${formatVerificationIdentity(change.identity)}: ${before} → ${after} min`;
    })
    .join("; ");
}

function isTrackingEvent(value: unknown): value is TrackingEvent {
  if (value === null || typeof value !== "object") return false;
  return (
    "requestId" in value && typeof value.requestId === "string" &&
    "kind" in value &&
    (value.kind === "path_score" || value.kind === "path_step_score") &&
    "timestamp" in value && typeof value.timestamp === "string" &&
    "activityId" in value &&
    (value.activityId === null || typeof value.activityId === "string") &&
    "stepId" in value &&
    (value.stepId === null || typeof value.stepId === "string") &&
    "deltaTimeMs" in value &&
    (value.deltaTimeMs === null || typeof value.deltaTimeMs === "number") &&
    "scoreCorrect" in value &&
    (value.scoreCorrect === null || typeof value.scoreCorrect === "number") &&
    "scoreTotal" in value &&
    (value.scoreTotal === null || typeof value.scoreTotal === "number") &&
    "status" in value &&
    (value.status === "pending" || value.status === "completed" ||
      value.status === "failed") &&
    "responseStatus" in value &&
    (value.responseStatus === null || typeof value.responseStatus === "number") &&
    "error" in value &&
    (value.error === null || typeof value.error === "string") &&
    (!("tabId" in value) || value.tabId === null ||
      (typeof value.tabId === "number" && Number.isFinite(value.tabId))) &&
    (!("course" in value) || value.course === null ||
      typeof value.course === "string") &&
    (!("unitIndex" in value) || value.unitIndex === null ||
      typeof value.unitIndex === "string") &&
    (!("lessonIndex" in value) || value.lessonIndex === null ||
      typeof value.lessonIndex === "string") &&
    (!("pathType" in value) || value.pathType === null ||
      typeof value.pathType === "string") &&
    (!("occurrence" in value) || value.occurrence === null ||
      typeof value.occurrence === "string") &&
    (!("method" in value) || typeof value.method === "string") &&
    (!("operation" in value) || typeof value.operation === "string") &&
    (!("complete" in value) || value.complete === null ||
      typeof value.complete === "boolean")
  );
}

function readEvents(value: unknown): TrackingEvent[] {
  return Array.isArray(value) ? value.filter(isTrackingEvent) : [];
}

function readActivityEstimates(value: unknown): Record<string, number> {
  if (value === null || typeof value !== "object" || Array.isArray(value)) {
    return {};
  }

  const estimates: Record<string, number> = {};
  for (const [activityId, minutes] of Object.entries(value)) {
    if (typeof minutes === "number" && Number.isFinite(minutes) && minutes > 0) {
      estimates[activityId] = minutes;
    }
  }
  return estimates;
}

function formatTimestamp(timestamp: string): string {
  const date = new Date(timestamp);
  return Number.isNaN(date.getTime()) ? timestamp : date.toLocaleString();
}

function downloadFile(filename: string, contentType: string, content: string) {
  const url = URL.createObjectURL(new Blob([content], { type: contentType }));
  const link = document.createElement("a");
  link.href = url;
  link.download = filename;
  link.click();
  URL.revokeObjectURL(url);
}

async function readActiveTabVerifications(selectedTab?: { id?: number; url?: string }): Promise<PathScoreVerification[]> {
  const tab = selectedTab ?? await getTab();
  if (typeof tab.url !== "string") {
    throw new Error("The active tab has no URL.");
  }
  let tabUrl: URL;
  try {
    tabUrl = new URL(tab.url);
  } catch {
    throw new Error("The active tab URL is invalid.");
  }
  if (tabUrl.hostname !== "totale.rosettastone.com") {
    throw new Error("The active tab is not a Rosetta Foundations tab.");
  }
  if (typeof tab.id !== "number") {
    throw new Error("The active Rosetta tab has no tab ID.");
  }
  const execution = await browser.scripting.executeScript({
    target: { tabId: tab.id },
    world: "MAIN",
    args: [PathScoreVerificationStorageKey],
    func: (storageKey: string): PageVerificationRead => {
      try {
        const raw = globalThis.sessionStorage.getItem(storageKey);
        if (raw === null) return { kind: "empty" };
        return { kind: "records", value: JSON.parse(raw) as unknown };
      } catch (cause) {
        return {
          kind: "error",
          message: cause instanceof Error ? cause.message : String(cause),
        };
      }
    },
  });
  const pageRead = execution[0]?.result as PageVerificationRead | undefined;
  if (pageRead === undefined) {
    throw new Error("The active Rosetta tab returned no persisted activity time.");
  }
  if (pageRead.kind === "error") throw new Error(pageRead.message);
  return pageRead.kind === "records" ? readVerifications(pageRead.value) : [];
}

function formatTrackingScope(event: TrackingEvent): string {
  const values = [
    event.course,
    event.unitIndex === null || event.unitIndex === undefined
      ? null
      : `unit ${event.unitIndex}`,
    event.lessonIndex === null || event.lessonIndex === undefined
      ? null
      : `lesson ${event.lessonIndex}`,
    event.pathType,
    event.occurrence === null || event.occurrence === undefined
      ? null
      : `occurrence ${event.occurrence}`,
  ];
  return values.filter((value): value is string => value !== null && value !== "").join(" / ") ||
    "scope unavailable";
}

function formatSummaryActivity(activityId: string): string {
  if (!activityId.startsWith("scope:")) return activityId;
  try {
    const values: unknown = JSON.parse(activityId.slice("scope:".length));
    if (
      Array.isArray(values) &&
      values.length === 5 &&
      values.every((value) => typeof value === "string")
    ) {
      return `${values[0]} / unit ${values[1]} / lesson ${values[2]} / ${values[3]} / occurrence ${values[4]}`;
    }
  } catch {
    // Keep an opaque scope key visible if persisted data is malformed.
  }
  return activityId;
}

export default function DiagnosticsPanel(): JSX.Element {
  const [events, setEvents] = useState<TrackingEvent[]>([]);
  const [estimates, setEstimates] = useState<Record<string, number>>({});
  const [error, setError] = useState<string | null>(null);
  const [verifications, setVerifications] = useState<PathScoreVerification[]>([]);
  const [verificationError, setVerificationError] = useState<string | null>(null);
  const [verificationRefreshing, setVerificationRefreshing] = useState(false);
  const [exporting, setExporting] = useState(false);

  const refreshVerifications = async (): Promise<void> => {
    setVerificationRefreshing(true);
    setVerificationError(null);
    try {
      setVerifications(await readActiveTabVerifications());
    } catch (cause) {
      setVerificationError(
        cause instanceof Error ? cause.message : String(cause),
      );
    } finally {
      setVerificationRefreshing(false);
    }
  };
  useEffect(() => {
    let mounted = true;
    const refresh = async () => {
      try {
        const stored = await browser.storage.session.get([
          TrackingDiagnosticsStorageKey,
          ActivityEstimatesStorageKey,
        ]);
        if (mounted) {
          setEvents(readEvents(stored[TrackingDiagnosticsStorageKey]));
          setEstimates(readActivityEstimates(stored[ActivityEstimatesStorageKey]));
          setError(null);
        }
      } catch (cause) {
        if (mounted) {
          setError(cause instanceof Error ? cause.message : String(cause));
        }
      }
    };

    const onStorageChanged = (
      changes: Record<string, { newValue?: unknown }>,
      areaName: string,
    ) => {
      if (areaName !== "session") return;

      const eventsChange = changes[TrackingDiagnosticsStorageKey];
      if (eventsChange !== undefined) {
        setEvents(readEvents(eventsChange.newValue));
      }

      const estimatesChange = changes[ActivityEstimatesStorageKey];
      if (estimatesChange !== undefined) {
        setEstimates(readActivityEstimates(estimatesChange.newValue));
      }
    };

    browser.storage.onChanged.addListener(onStorageChanged);
    void refresh();
    return () => {
      mounted = false;
      browser.storage.onChanged.removeListener(onStorageChanged);
    };
  }, []);

  const clear = async () => {
    try {
      await browser.storage.session.remove(TrackingDiagnosticsStorageKey);
      setEvents([]);
      setError(null);
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : String(cause));
    }
  };

  const saveEstimate = async (activityId: string, rawMinutes: string) => {
    const next = { ...estimates };
    if (rawMinutes === "") {
      delete next[activityId];
    } else {
      const minutes = Number(rawMinutes);
      if (!Number.isFinite(minutes) || minutes <= 0) return;
      next[activityId] = minutes;
    }

    setEstimates(next);
    try {
      await browser.storage.session.set({
        [ActivityEstimatesStorageKey]: next,
      });
      setError(null);
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : String(cause));
    }
  };

  const exportFile = async (format: "json" | "csv"): Promise<void> => {
    setExporting(true);
    setError(null);
    try {
      const date = new Date().toISOString().replaceAll(":", "-");
      if (format === "json") {
        const tab = await getTab();
        const key = validationJobStatusKey(tab.id);
        const [freshVerifications, stored] = await Promise.all([
          readActiveTabVerifications(tab),
          browser.storage.session.get(key),
        ]);
        downloadFile(
          `rosettastonks-tracking-${date}.json`,
          "application/json",
          trackingEventsToJson(events, freshVerifications, stored[key]),
        );
      } else {
        downloadFile(
          `rosettastonks-tracking-${date}.csv`,
          "text/csv",
          trackingEventsToCsv(events),
        );
      }
    } catch (cause) {
      setError(
        `Export failed: ${cause instanceof Error ? cause.message : String(cause)}`,
      );
    } finally {
      setExporting(false);
    }
  };

  const summaries = summarizeTrackingEvents(events);

  return (
    <section className="diagnostics" aria-labelledby="diagnostics-title">
      <div className="diagnostics-heading">
        <h2 id="diagnostics-title">Diagnostics</h2>
        <span>{events.length} requests</span>
      </div>
      <p className="diagnostics-note">
        Read-only log of the last 200 score requests. JSON export also includes timing checks.
      </p>
      {events.length >= 200 && (
        <p className="diagnostics-error" role="status">
          The request log is at its 200-request cap; older requests may be missing.
        </p>
      )}
      <div className="diagnostics-heading">
        <h3>Saved activity time</h3>
        <button type="button"
          onClick={() => void refreshVerifications()}
          disabled={verificationRefreshing}
        >
          {verificationRefreshing ? "Refreshing…" : "Refresh"}
        </button>
      </div>
      {verificationError && (
        <p className="diagnostics-error" role="alert">
          {verificationError}
        </p>
      )}
      {verifications.length === 0 ? (
        <p className="diagnostics-note">No records yet.</p>
      ) : (
        <div className="diagnostics-table-wrap">
          <table>
            <thead>
              <tr>
                <th>Activity</th>
                <th>Requested<br />(min)</th>
                <th>Stored before → after<br />(min)</th>
                <th>Saved increase<br />(min)</th>
                <th>Status</th>
              </tr>
            </thead>
            <tbody>
              {verifications.map((verification) => (
                <React.Fragment key={`${verification.activityId}-${verification.timestamp}`}>
                  <tr>
                  <td title={formatVerificationIdentity(verification.identity)}>
                    <strong>{verification.activityId}</strong>
                  </td>
                  <td>{formatVerificationMinutes(verification.targetDeltaTimeMs)}</td>
                  <td title={`${verification.beforeTotalTimeMs ?? "unavailable"} → ${verification.afterTotalTimeMs ?? "unavailable"} ms`}>
                    {formatVerificationMinutes(verification.beforeTotalTimeMs)}
                    {" → "}
                    {formatVerificationMinutes(verification.afterTotalTimeMs)}
                  </td>
                  <td title={verification.observedDeltaTimeMs === null ? undefined : `${verification.observedDeltaTimeMs} ms`}>
                    {formatVerificationMinutes(verification.observedDeltaTimeMs)}
                  </td>
                  <td>{verification.status}</td>
                  </tr>
                  <tr>
                    <td colSpan={5}>
                      <details className="verification-details">
                        <summary>Scope and verification details</summary>
                        <p>{verification.lessonKey}</p>
                        <p>{formatVerificationIdentity(verification.identity)}</p>
                        <p>Other activity changes: {formatOtherActivityChanges(verification.otherActivityChanges)}</p>
                        {verification.error && <p className="diagnostics-error">{verification.error}</p>}
                        <p>{formatTimestamp(verification.timestamp)}</p>
                      </details>
                    </td>
                  </tr>
                </React.Fragment>
              ))}
            </tbody>
          </table>
        </div>
      )}
      {error && <p className="diagnostics-error" role="alert">{error}</p>}
      <div className="diagnostics-actions">
        <button type="button"
          onClick={() => void exportFile("json")}
          disabled={events.length === 0 || exporting}
        >
          {exporting ? "Exporting…" : "Export JSON"}
        </button>
        <button type="button"
          onClick={() => void exportFile("csv")}
          disabled={events.length === 0 || exporting}
        >
          Export CSV
        </button>
        <button type="button" onClick={clear} disabled={events.length === 0 || exporting}>
          Clear request log
        </button>
      </div>
      {summaries.length > 0 && (
        <>
          <h3>Per-scope timing</h3>
          <div className="diagnostics-table-wrap">
            <table>
              <thead>
                <tr>
                  <th>Activity or scope</th>
                  <th>path_score</th>
                  <th>path_step_score</th>
                  <th>Manual estimate (min)</th>
                  <th>Observed delta (min)</th>
                  <th>Difference (min)</th>
                </tr>
              </thead>
              <tbody>
                {summaries.map((summary) => {
                  const observedMinutes = summary.deltaTimeMs / 60_000;
                  const estimatedMinutes = estimates[summary.activityId];
                  return (
                    <tr key={summary.activityId}>
                      <td>{formatSummaryActivity(summary.activityId)}</td>
                      <td>{summary.pathScores}</td>
                      <td>{summary.stepScores}</td>
                      <td>
                        <input
                          aria-label={`Manual time estimate for ${formatSummaryActivity(summary.activityId)} in minutes`}
                          type="number"
                          min={1}
                          step={1}
                          value={estimatedMinutes ?? ""}
                          onChange={(event) =>
                            void saveEstimate(summary.activityId, event.target.value)
                          }
                        />
                      </td>
                      <td>{observedMinutes.toFixed(1)}</td>
                      <td>
                        {estimatedMinutes === undefined
                          ? "—"
                          : (observedMinutes - estimatedMinutes).toFixed(1)}
                      </td>
                    </tr>
                  );
                })}
              </tbody>
            </table>
          </div>
        </>
      )}
      <h3>Recent requests</h3>
      {events.length === 0 ? (
        <p className="diagnostics-note">No requests yet.</p>
      ) : (
        <div className="diagnostics-table-wrap">
          <table>
            <thead>
              <tr>
                <th>Type</th>
                <th>HTTP method</th>
                <th>API operation</th>
                <th>Complete</th>
                <th>Activity</th>
                <th>Step</th>
                <th>Time</th>
                <th>Delta (ms)</th>
                <th>Score</th>
                <th>Request</th>
                <th>Response</th>
              </tr>
            </thead>
            <tbody>
              {events.slice(0, 200).map((event) => (
                <tr key={event.requestId}>
                  <td>{event.kind}</td>
                  <td>{event.method ?? "—"}</td>
                  <td>{event.operation ?? "—"}</td>
                  <td>
                    {event.complete === null || event.complete === undefined
                      ? "—"
                      : String(event.complete)}
                  </td>
                  <td title={event.activityId === null ? `Scope: ${formatTrackingScope(event)}` : undefined}>
                    {event.activityId ?? "—"}
                  </td>
                  <td>{event.stepId ?? "—"}</td>
                  <td>{formatTimestamp(event.timestamp)}</td>
                  <td>{event.deltaTimeMs ?? "—"}</td>
                  <td>
                    {event.scoreCorrect === null || event.scoreTotal === null
                      ? "—"
                      : `${event.scoreCorrect}/${event.scoreTotal}`}
                  </td>
                  <td title={event.error ?? undefined}>{event.status}</td>
                  <td>{event.responseStatus ?? "—"}</td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )}
    </section>
  );
}
