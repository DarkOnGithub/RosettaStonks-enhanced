import { isAutomationActive, type AutomationAPI, type AutomationStatus } from "./activity_automation.ts";
import { AutomationQueueStorageKey } from "./automation_queue.ts";
import {
  AutomationSessionStorageKey,
  formatClock,
  formatTimeOfDay,
  queuedWaitMs,
  readAutomationSession,
  summarizeAutomationProgress,
  type QueuedWait,
} from "./automation_progress.ts";

const StateLabels: Record<AutomationStatus["state"], string> = {
  running: "Running",
  saving: "Saving",
  paused: "Paused",
  completed: "Completed",
  stopped: "Stopped",
  failed: "Failed",
};

const Styles = `
:host { all: initial; }
.box {
  position: fixed; right: 16px; bottom: 16px; z-index: 2147483647;
  width: 248px; padding: 12px; border: 1px solid #3a3a3a; border-radius: 12px;
  background: rgba(14, 14, 14, 0.94); color: #ededed; box-shadow: 0 10px 30px rgba(0, 0, 0, 0.45);
  font: 12px/1.35 system-ui, -apple-system, "Segoe UI", Roboto, sans-serif;
  backdrop-filter: blur(6px);
}
.box[hidden] { display: none; }
.head { display: flex; align-items: center; gap: 8px; }
.brand { font-weight: 700; }
.state { margin-left: auto; padding: 1px 8px; border: 1px solid #555; border-radius: 999px; font-size: 11px; font-weight: 700; }
.state.active { border-color: #ededed; background: #ededed; color: #0e0e0e; }
.close { width: 20px; height: 20px; padding: 0; border: 0; background: none; color: #8a8a8a; font-size: 15px; cursor: pointer; }
.close:hover { color: #ededed; }
.big { margin-top: 8px; font-size: 26px; font-weight: 700; font-variant-numeric: tabular-nums; letter-spacing: -0.02em; }
.sub, .row { color: #9a9a9a; font-variant-numeric: tabular-nums; }
.bar { height: 4px; margin: 8px 0 6px; overflow: hidden; border-radius: 999px; background: #2a2a2a; }
.bar > span { display: block; height: 100%; background: #ededed; transition: width 0.4s ease; }
.row { display: flex; justify-content: space-between; gap: 8px; }
.row b { color: #ededed; font-weight: 600; }
.error { margin-top: 6px; color: #ff9b9b; }
`;

interface Fields {
  host: HTMLElement;
  box: HTMLElement;
  state: HTMLElement;
  big: HTMLElement;
  sub: HTMLElement;
  bar: HTMLElement;
  exercise: HTMLElement;
  nextSave: HTMLElement;
  queueRow: HTMLElement;
  queue: HTMLElement;
  totalRow: HTMLElement;
  total: HTMLElement;
  sessionRow: HTMLElement;
  session: HTMLElement;
  error: HTMLElement;
}

function readQueue(storage: Storage): QueuedWait[] {
  try {
    const parsed: unknown = JSON.parse(storage.getItem(AutomationQueueStorageKey) ?? "[]");
    if (!Array.isArray(parsed)) return [];
    return parsed.flatMap((item) => {
      if (typeof item !== "object" || item === null || typeof item.title !== "string" ||
        !Number.isSafeInteger(item.targetTotalTimeMs)) return [];
      return [{ title: item.title, waitMs: queuedWaitMs(item) }];
    });
  } catch {
    return [];
  }
}

function build(document: Document): Fields {
  const host = document.createElement("rosettastonks-progress");
  // A closed root keeps these nodes out of the page's own queries, including the automation adapter's.
  const root = host.attachShadow({ mode: "closed" });
  const style = document.createElement("style");
  style.textContent = Styles;
  const box = document.createElement("div");
  box.className = "box";
  box.hidden = true;
  box.setAttribute("role", "status");
  box.innerHTML = `
    <div class="head"><span class="brand">RosettaStonks</span><span class="state"></span><button class="close" type="button" aria-label="Hide">×</button></div>
    <div class="big"></div>
    <div class="sub"></div>
    <div class="bar"><span></span></div>
    <div class="row"><span>Exercise</span><b data-f="exercise"></b></div>
    <div class="row"><span>Next save</span><b data-f="nextSave"></b></div>
    <div class="row" data-f="queueRow"><span>Queue</span><b data-f="queue"></b></div>
    <div class="row" data-f="totalRow"><span>All done at</span><b data-f="total"></b></div>
    <div class="row" data-f="sessionRow"><span>Session</span><b data-f="session"></b></div>
    <div class="error"></div>`;
  root.append(style, box);
  document.body!.append(host);
  const field = (name: string): HTMLElement => box.querySelector<HTMLElement>(`[data-f="${name}"]`)!;
  return {
    host,
    box,
    state: box.querySelector(".state")!,
    big: box.querySelector(".big")!,
    sub: box.querySelector(".sub")!,
    bar: box.querySelector(".bar > span")!,
    exercise: field("exercise"),
    nextSave: field("nextSave"),
    queueRow: field("queueRow"),
    queue: field("queue"),
    totalRow: field("totalRow"),
    total: field("total"),
    sessionRow: field("sessionRow"),
    session: field("session"),
    error: box.querySelector(".error")!,
  };
}

/** Shows live run progress on the Rosetta page; display only, never controls the run. */
export function installAutomationOverlay(api: AutomationAPI, document: Document = globalThis.document): void {
  let fields: Fields | null = null;
  // Terminal states are shown only for runs this page instance saw active, so a reload does not resurface stale results.
  const seenActive = new Set<string>();
  let dismissed: string | null = null;

  function render(status: AutomationStatus | null): void {
    const runKey = status === null ? null : `${status.documentUrl}\u0000${status.activityId}`;
    const active = isAutomationActive(status);
    if (active && runKey !== null) seenActive.add(runKey);
    const visible = status !== null && runKey !== null && seenActive.has(runKey) &&
      dismissed !== `${runKey}\u0000${status.state}`;
    if (!visible) {
      if (fields !== null) fields.box.hidden = true;
      return;
    }
    if (document.body === null) return;
    if (fields === null) {
      fields = build(document);
      const close = fields.box.querySelector<HTMLButtonElement>(".close")!;
      close.addEventListener("click", () => {
        if (lastStatus !== null) dismissed = `${lastStatus.documentUrl}\u0000${lastStatus.activityId}\u0000${lastStatus.state}`;
        fields!.box.hidden = true;
      });
    }
    if (!fields.host.isConnected) document.body.append(fields.host);
    const now = Date.now();
    const queue = readQueue(globalThis.sessionStorage);
    const session = readAutomationSession(globalThis.sessionStorage.getItem(AutomationSessionStorageKey));
    const progress = summarizeAutomationProgress(status, queue, session, now);
    const percent = Math.min(100, ((status.recordedTimeMs ?? 0) / Math.max(1, status.targetTotalTimeMs)) * 100);

    fields.box.hidden = false;
    fields.state.textContent = StateLabels[status.state];
    fields.state.classList.toggle("active", active);
    fields.big.textContent = progress.activityRemainingMs === null ? "—" : formatClock(progress.activityRemainingMs);
    fields.sub.textContent = status.recordedTimeMs === null
      ? "Reading saved time…"
      : `${formatClock(status.recordedTimeMs)} saved of ${formatClock(status.targetTotalTimeMs)}`;
    fields.bar.style.width = `${percent}%`;
    fields.exercise.textContent = `${status.exerciseIndex} / ${status.exerciseCount}`;
    fields.nextSave.textContent = active ? formatClock(status.remainingMs) : "—";
    fields.queueRow.hidden = queue.length === 0;
    fields.queue.textContent = `${queue.length} · ${formatClock(progress.queueRemainingMs)}`;
    const running = status.state === "running" || status.state === "saving";
    fields.totalRow.hidden = !running || progress.totalRemainingMs === null;
    fields.total.textContent = progress.totalRemainingMs === null
      ? ""
      : `${formatTimeOfDay(now + progress.totalRemainingMs)} (${formatClock(progress.totalRemainingMs)})`;
    fields.sessionRow.hidden = progress.sessionElapsedMs === null;
    fields.session.textContent = progress.sessionElapsedMs === null ? "" : formatClock(progress.sessionElapsedMs);
    fields.error.hidden = status.error === null;
    fields.error.textContent = status.error ?? "";
  }

  let lastStatus: AutomationStatus | null = null;
  let polling = false;
  async function refresh(): Promise<void> {
    if (polling) return;
    polling = true;
    try {
      lastStatus = await api.command({ action: "status" });
      render(lastStatus);
    } catch {
      // Status reads have no side effects; the next tick retries.
    } finally {
      polling = false;
    }
  }
  globalThis.setInterval(() => void refresh(), 1_000);
}
