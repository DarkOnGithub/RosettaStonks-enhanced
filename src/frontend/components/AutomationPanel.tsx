import React, { JSX, useEffect, useRef, useState } from "react";
import { isAutomationActive, type AutomationStatus } from "../../lib/activity_automation.ts";
import { formatClock, formatTimeOfDay, summarizeAutomationProgress } from "../../lib/automation_progress.ts";
import { AutomationService, type AutomationQueueInfo } from "../automation_service.ts";

interface Props {
  service: AutomationService;
  onStatusChange: (status: AutomationStatus | null) => void;
  onStatusLoaded: (loaded: boolean) => void;
}

type Action = "pause" | "resume" | "stop";

const StateLabels: Record<AutomationStatus["state"], string> = {
  running: "Running",
  saving: "Saving",
  paused: "Paused",
  completed: "Completed",
  stopped: "Stopped",
  failed: "Failed",
};

export default function AutomationPanel({ service, onStatusChange, onStatusLoaded }: Props): JSX.Element | null {
  const [status, setStatus] = useState<AutomationStatus | null>(null);
  const [queueInfo, setQueueInfo] = useState<AutomationQueueInfo>({ queue: [], queueError: null, session: null });
  const [pendingAction, setPendingAction] = useState<Action | null>(null);
  const [error, setError] = useState<string | null>(null);
  const actionInFlight = useRef(false);

  useEffect(() => {
    let mounted = true;
    let refreshing = false;
    async function refreshStatus(): Promise<void> {
      if (refreshing || actionInFlight.current) return;
      refreshing = true;
      try {
        const next = await service.command({ action: "status" });
        if (!mounted) return;
        setStatus(next);
        setQueueInfo(service.queueInfo());
        onStatusChange(next);
        onStatusLoaded(true);
        setError(null);
      } catch (cause) {
        if (mounted) {
          setError(cause instanceof Error ? cause.message : String(cause));
          onStatusLoaded(false);
        }
      } finally { refreshing = false; }
    }
    void refreshStatus();
    const timer = globalThis.setInterval(() => void refreshStatus(), 1_000);
    return () => { mounted = false; globalThis.clearInterval(timer); };
  }, [service, onStatusChange, onStatusLoaded]);

  async function runAction(action: Action): Promise<void> {
    if (actionInFlight.current) return;
    actionInFlight.current = true;
    setPendingAction(action);
    setError(null);
    try {
      const next = await service.command({ action });
      if (next === null) throw new Error("The activity automation did not return a status.");
      setStatus(next);
      setQueueInfo(service.queueInfo());
      onStatusChange(next);
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : String(cause));
    } finally { actionInFlight.current = false; setPendingAction(null); }
  }

  const active = isAutomationActive(status);
  const queue = queueInfo.queue;
  if (status === null && queue.length === 0 && queueInfo.queueError === null && error === null) return null;

  const now = Date.now();
  const progress = summarizeAutomationProgress(status, queue, queueInfo.session, now);
  const running = status?.state === "running" || status?.state === "saving";
  const percent = status === null
    ? 0
    : Math.min(100, ((status.recordedTimeMs ?? 0) / Math.max(1, status.targetTotalTimeMs)) * 100);
  const busy = pendingAction !== null;

  return (
    <section className={`card run-card${status === null ? "" : ` run-${status.state}`}`} aria-label="Auto-completion">
      {status !== null && <>
        <div className="section-head">
          <span className={`pill pill-${status.state}`} role="status">{StateLabels[status.state]}</span>
          <span className="muted">Exercise {status.exerciseIndex} / {status.exerciseCount}</span>
        </div>
        <div className="run-stats">
          <div>
            <span className="stat-value">{progress.activityRemainingMs === null ? "—" : formatClock(progress.activityRemainingMs)}</span>
            <span className="stat-label">activity left</span>
          </div>
          <div>
            <span className="stat-value">{active ? formatClock(status.remainingMs) : "—"}</span>
            <span className="stat-label">next save</span>
          </div>
          <div>
            <span className="stat-value">{progress.sessionElapsedMs === null ? "—" : formatClock(progress.sessionElapsedMs)}</span>
            <span className="stat-label">session</span>
          </div>
        </div>
        <div className="progress" role="progressbar" aria-label="Saved activity time"
          aria-valuemin={0} aria-valuemax={status.targetTotalTimeMs} aria-valuenow={status.recordedTimeMs ?? 0}>
          <span style={{ width: `${percent}%` }} />
        </div>
        <div className="progress-legend muted">
          <span>{status.recordedTimeMs === null ? "Reading…" : formatClock(status.recordedTimeMs)} saved</span>
          <span>{formatClock(status.targetTotalTimeMs)} target</span>
        </div>
        {status.error !== null && <p className="callout callout-error" role="alert">{status.error}</p>}
      </>}
      {(queue.length > 0 || running) && (
        <dl className="totals">
          {queue.length > 0 && <><dt>Queue · {queue.length}</dt><dd>{formatClock(progress.queueRemainingMs)}</dd></>}
          {progress.totalRemainingMs !== null && <><dt>Total left</dt><dd>{formatClock(progress.totalRemainingMs)}</dd></>}
          {running && progress.totalRemainingMs !== null && <><dt>All done at</dt><dd>{formatTimeOfDay(now + progress.totalRemainingMs)}</dd></>}
        </dl>
      )}
      {status !== null && active && (
        <div className="button-row">
          {status.state === "paused"
            ? <button type="button" className="btn-primary grow" disabled={busy} onClick={() => void runAction("resume")}>▶ Resume</button>
            : <button type="button" className="grow" disabled={status.state === "saving" || busy} onClick={() => void runAction("pause")}>❚❚ Pause</button>}
          <button type="button" className="btn-danger grow" disabled={busy} onClick={() => void runAction("stop")}>■ Stop</button>
        </div>
      )}
      {queue.length > 0 && (
        <div className="up-next">
          <span className="eyebrow">Up next</span>
          <ol>
            {queue.slice(0, 3).map((item, position) => (
              <li key={`${position}-${item.title}`}><span>{item.title}</span><span className="muted">{formatClock(item.waitMs)}</span></li>
            ))}
          </ol>
          {queue.length > 3 && <span className="muted">+{queue.length - 3} more</span>}
        </div>
      )}
      {active && <p className="hint">Keep the browser open and the computer awake. Leaving the page stops the run.</p>}
      {queueInfo.queueError !== null && <p className="callout callout-error" role="alert">{queueInfo.queueError}</p>}
      {error !== null && <p className="callout callout-error" role="alert">{error}</p>}
    </section>
  );
}
