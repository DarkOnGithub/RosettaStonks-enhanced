import React, { JSX, useEffect, useState } from "react";
import {
  summarizeTrackingEvents,
  TrackingDiagnosticsStorageKey,
  TrackingEvent,
  trackingEventsToCsv,
  trackingEventsToJson,
} from "../../lib/diagnostics.ts";

const ActivityEstimatesStorageKey = "activity_time_estimates";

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
    (value.error === null || typeof value.error === "string")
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

export default function DiagnosticsPanel(): JSX.Element {
  const [events, setEvents] = useState<TrackingEvent[]>([]);
  const [estimates, setEstimates] = useState<Record<string, number>>({});
  const [error, setError] = useState<string | null>(null);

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

  const exportFile = (format: "json" | "csv") => {
    const date = new Date().toISOString().replaceAll(":", "-");
    if (format === "json") {
      downloadFile(
        `rosettastonks-tracking-${date}.json`,
        "application/json",
        trackingEventsToJson(events),
      );
    } else {
      downloadFile(
        `rosettastonks-tracking-${date}.csv`,
        "text/csv",
        trackingEventsToCsv(events),
      );
    }
  };

  const summaries = summarizeTrackingEvents(events);

  return (
    <section className="diagnostics" aria-labelledby="diagnostics-title">
      <div className="diagnostics-heading">
        <h2 id="diagnostics-title">Tracking diagnostics</h2>
        <span>{events.length} requests</span>
      </div>
      <p className="diagnostics-note">
        Passive session log of normal path_score and path_step_score traffic.
        Manual estimates are local only. This panel does not navigate, submit,
        replay, or modify exercise data.
      </p>
      {error && <p className="diagnostics-error" role="alert">{error}</p>}
      <div className="diagnostics-actions">
        <button onClick={() => exportFile("json")} disabled={events.length === 0}>
          Export JSON
        </button>
        <button onClick={() => exportFile("csv")} disabled={events.length === 0}>
          Export CSV
        </button>
        <button onClick={clear} disabled={events.length === 0}>
          Clear log
        </button>
      </div>
      {summaries.length > 0 && (
        <>
          <h3>Per-activity timing</h3>
          <div className="diagnostics-table-wrap">
            <table>
              <thead>
                <tr>
                  <th>Activity</th>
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
                      <td>{summary.activityId}</td>
                      <td>{summary.pathScores}</td>
                      <td>{summary.stepScores}</td>
                      <td>
                        <input
                          aria-label={`Manual time estimate for ${summary.activityId} in minutes`}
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
        <p>No tracking requests observed yet.</p>
      ) : (
        <div className="diagnostics-table-wrap">
          <table>
            <thead>
              <tr>
                <th>Type</th>
                <th>Activity</th>
                <th>Step</th>
                <th>Time</th>
                <th>Delta (ms)</th>
                <th>Score</th>
                <th>Request</th>
                <th>HTTP</th>
              </tr>
            </thead>
            <tbody>
              {events.slice(0, 100).map((event) => (
                <tr key={event.requestId}>
                  <td>{event.kind}</td>
                  <td>{event.activityId ?? "—"}</td>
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
