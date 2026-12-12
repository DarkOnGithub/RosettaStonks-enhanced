import {
  AutomationHookKey,
  AutomationBackgroundEvent,
  AutomationPrepareEvent,
  AutomationLeaseStorageKey,
  AutomationStatusStorageKey,
  AutomationMaxTargetTimeMs,
  isAutomationTarget,
  isAutomationActive,
  ValidationLeaseStorageKey,
  type AutomationActivity,
  type AutomationAPI,
  type AutomationCommand,
  type AutomationPageAdapter,
  type AutomationStatus,
} from "./activity_automation.ts";
import {
  PathScoreDrainKey,
  PathScorePayloadEnabledStorageKey,
  PathScorePendingTargetStorageKey,
  PathScoreToggleEvent,
} from "./path_score.ts";
import { installPreparedAutomation } from "./automation_preparation.ts";
import {
  advanceAutomationQueue,
  AutomationQueueStorageKey,
  startAutomationQueue,
  type AutomationQueueHost,
} from "./automation_queue.ts";
import { navigateNative, createAutomationPageAdapter, prepareAutomationPage, preferAutomationContinue } from "./automation_page.ts";
import { AutomationSessionStorageKey, nextAutomationSession, readAutomationSession } from "./automation_progress.ts";
import { installAutomationOverlay } from "./automation_overlay.ts";

export interface AutomationQueueStatusHost {
  storage: Pick<Storage, "removeItem">;
  schedule(callback: () => void, delayMs: number): number;
  advance(completedActivityId: string): boolean;
}

/** Advances once after each active run completes; stop and failure discard the remainder. */
export function createAutomationQueueStatusHandler(
  host: AutomationQueueStatusHost,
): (status: AutomationStatus) => void {
  let activeRun: string | null = null;
  return (status): void => {
    const runKey = `${status.documentUrl}\u0000${status.activityId}`;
    if (status.state === "stopped" || status.state === "failed") {
      host.storage.removeItem(AutomationQueueStorageKey);
      activeRun = null;
      return;
    }
    if (status.state === "running" || status.state === "saving" || status.state === "paused") {
      activeRun = runKey;
      return;
    }
    if (status.state !== "completed" || activeRun !== runKey) return;
    activeRun = null;
    host.schedule(() => { host.advance(status.activityId); }, 0);
  };
}

export interface AutomationRuntime {
  storage: Pick<Storage, "getItem" | "setItem" | "removeItem">;
  now(): number;
  url(): string;
  schedule(callback: () => void, delayMs: number): number;
  cancel(handle: number): void;
  prepare(activity: AutomationActivity, signal: AbortSignal): Promise<void>;
  onStatusChange?(status: AutomationStatus): void;
}

/** Integer shares follow positive weights without front-loading rounding. */
export function allocateAutomationWait(durationMs: number, weights: number[]): number[] {
  if (!Number.isSafeInteger(durationMs) || durationMs <= 0 || durationMs > AutomationMaxTargetTimeMs) {
    throw new Error("The remaining duration must be positive and within the activity target limit.");
  }
  if (weights.length === 0 || weights.some((weight) => !Number.isSafeInteger(weight) || weight < 0)) {
    throw new Error("The activity has no readable exercise groups.");
  }
  const total = weights.reduce((sum, weight) => sum + weight, 0);
  if (!Number.isSafeInteger(total)) throw new Error("The activity has an invalid question count.");
  if (total === 0) return weights.map(() => 0);
  let cumulative = 0;
  let allocated = 0;
  return weights.map((weight) => {
    cumulative += weight;
    const boundary = Math.round(durationMs * (cumulative / total));
    const share = boundary - allocated;
    allocated = boundary;
    return share;
  });
}

function sameActivity(actual: AutomationActivity, expected: AutomationActivity): boolean {
  return actual.documentUrl === expected.documentUrl && actual.activityId === expected.activityId &&
    (Object.keys(expected.identity) as Array<keyof typeof expected.identity>).every(
      (key) => actual.identity[key] === expected.identity[key],
    );
}

const MaxExerciseRecoveries = 5;

interface Run {
  adapter: AutomationPageAdapter;
  activity: AutomationActivity;
  exercises: AutomationActivity["exercises"];
  index: number;
  status: AutomationStatus;
  controller: AbortController;
  lastSample: number;
  timer: number | null;
  advancingTo: string | null;
  recovering: boolean;
  recoveries: number;
}

export function createActivityAutomation(
  createAdapter: () => AutomationPageAdapter,
  runtime: AutomationRuntime,
): AutomationAPI {
  let run: Run | null = null;
  let previous: AutomationStatus | null = null;
  const stored = runtime.storage.getItem(AutomationStatusStorageKey);
  if (stored !== null) {
    try {
      const parsed = JSON.parse(stored) as AutomationStatus;
      if (typeof parsed.documentUrl === "string" && typeof parsed.state === "string" &&
        Number.isSafeInteger(parsed.targetTotalTimeMs) && parsed.targetTotalTimeMs > 0 &&
        (parsed.recordedTimeMs === null || (Number.isSafeInteger(parsed.recordedTimeMs) && parsed.recordedTimeMs >= 0))) {
        previous = isAutomationActive(parsed)
          ? { ...parsed, state: "stopped", error: "The page reloaded. Prepare the activity again to start a new run." }
          : parsed;
      }
    } catch { /* A damaged diagnostic must not create a run. */ }
  }

  function publish(current: Run): void {
    previous = { ...current.status };
    runtime.storage.setItem(AutomationStatusStorageKey, JSON.stringify(previous));
    runtime.onStatusChange?.(previous);
  }

  function inspectBound(current: Run): boolean {
    current.controller.signal.throwIfAborted();
    if (runtime.url() !== current.activity.documentUrl) throw new Error("The activity changed. Automation stopped.");
    // The adapter owns readiness and scope checks during its native transition.
    if (current.advancingTo !== null) return false;
    const actual = current.adapter.readActivity();
    if (!sameActivity(actual, current.activity)) throw new Error("The current exercise changed. Automation stopped.");
    const unchanged = actual.exercises.length === current.activity.exercises.length &&
      actual.exercises.every((exercise, index) => {
        const expected = current.activity.exercises[index];
        return exercise.stepId === expected.stepId && exercise.index === expected.index && exercise.challenges === expected.challenges &&
          exercise.speech === expected.speech;
      });
    if (!unchanged) throw new Error("The activity's exercise groups changed. Automation stopped.");
    if (actual.currentStepId === current.exercises[current.index].stepId) return false;
    if (current.activity.exercises.some((exercise) => exercise.stepId === actual.currentStepId)) return true;
    throw new Error("The current exercise changed. Automation stopped.");
  }

  function assertBound(current: Run): void {
    if (inspectBound(current)) throw new Error("The current exercise changed. Automation stopped.");
  }

  function sample(current: Run): void {
    const now = runtime.now();
    const elapsed = Math.max(0, now - current.lastSample);
    current.lastSample = now;
    const creditedWait = Math.min(elapsed, current.status.remainingMs);
    current.status.elapsedMs += creditedWait;
    current.status.remainingMs -= creditedWait;
  }

  function finish(current: Run, state: "completed" | "stopped" | "failed", error: string | null): void {
    if (run !== current) return;
    if (current.timer !== null) runtime.cancel(current.timer);
    current.timer = null;
    current.controller.abort();
    current.status.state = state;
    current.status.error = error;
    try {
      current.adapter.restore();
    } catch (cause) {
      current.status.state = "failed";
      current.status.error = `Could not restore the page: ${cause instanceof Error ? cause.message : String(cause)}`;
    } finally {
      run = null;
      runtime.storage.removeItem(AutomationLeaseStorageKey);
      publish(current);
    }
  }

  function schedule(current: Run): void {
    if (run !== current) return;
    const immediate = current.status.remainingMs === 0 && !current.recovering;
    const delay = current.status.state === "running"
      ? Math.min(1_000, Math.max(immediate ? 0 : 1, current.status.remainingMs))
      : 1_000;
    current.timer = runtime.schedule(() => tick(current), delay);
  }
  function beginRecovery(current: Run): void {
    if (run !== current || current.recovering || current.status.state === "saving" || current.advancingTo !== null) return;
    if (current.recoveries >= MaxExerciseRecoveries) {
      finish(current, "failed", "Rosetta kept switching exercises; automation stopped.");
      return;
    }
    if (current.status.state === "running") sample(current);
    current.recoveries++;
    current.recovering = true;
    void (async () => {
      try {
        await current.adapter.returnTo(current.exercises[current.index], current.controller.signal);
        if (run === current) current.recovering = false;
      } catch (cause) {
        if (run === current) finish(current, "failed", cause instanceof Error ? cause.message : String(cause));
      }
    })();
  }

  async function saveAndAdvance(current: Run): Promise<void> {
    try {
      assertBound(current);
      const recordedTime = await current.adapter.save(current.exercises[current.index], current.controller.signal);
      if (run !== current) return;
      assertBound(current);
      if (!Number.isSafeInteger(recordedTime) || recordedTime < (current.status.recordedTimeMs ?? 0)) {
        throw new Error("The saved activity total regressed or became unreadable.");
      }
      current.status.recordedTimeMs = recordedTime;
      const missing = Math.max(0, current.status.targetTotalTimeMs - recordedTime);
      if (missing === 0) {
        finish(current, "completed", null);
        return;
      }
      if (current.index + 1 === current.exercises.length) {
        throw new Error("The activity ended before its time target was reached. No extra save was attempted.");
      }
      const next = current.exercises[current.index + 1];
      current.advancingTo = next.stepId;
      await current.adapter.advance(next, current.controller.signal);
      if (run !== current) return;
      assertBound(current);
      if (current.adapter.readActivity().currentStepId !== next.stepId) throw new Error("The next exercise did not open.");
      current.index++;
      current.advancingTo = null;
      current.recoveries = 0;
      current.status.exerciseIndex = current.index + 1;
      current.status.stepId = next.stepId;
      current.status.remainingMs = allocateAutomationWait(
        missing,
        current.exercises.slice(current.index).map((group) => group.speech ? 0 : group.challenges),
      )[0];
      current.status.state = "running";
      current.lastSample = runtime.now();
      publish(current);
      if (current.timer !== null) runtime.cancel(current.timer);
      current.timer = null;
      schedule(current);
    } catch (cause) {
      if (run === current) finish(current, "failed", cause instanceof Error ? cause.message : String(cause));
    }
  }

  function tick(current: Run): void {
    current.timer = null;
    if (run !== current) return;
    try {
      const drifted = inspectBound(current);
      if (drifted && current.status.state === "saving") throw new Error("The current exercise changed. Automation stopped.");
      if (current.status.state === "running" && runtime.now() - current.lastSample > 20 * 60_000) {
        throw new Error("The browser was suspended too long. No saved time is assumed; start a new run.");
      }
      if (current.status.state === "running") sample(current);
      if (drifted && (current.status.state === "running" || current.status.state === "paused")) beginRecovery(current);
      if (!drifted && !current.recovering && current.status.state !== "paused") current.adapter.keepAlive();
      if (current.status.state === "running" && current.status.remainingMs <= 0 && !current.recovering && !drifted) {
        current.status.state = "saving";
        void saveAndAdvance(current);
      }
      if (run === current) {
        publish(current);
        schedule(current);
      }
    } catch (cause) {
      finish(current, "failed", cause instanceof Error ? cause.message : String(cause));
    }
  }
  async function start(command: AutomationCommand): Promise<AutomationStatus> {
    if (run !== null || runtime.storage.getItem(AutomationLeaseStorageKey) !== null ||
      runtime.storage.getItem(ValidationLeaseStorageKey) !== null) {
      throw new Error("Stop the current automation or wait for validation to finish first.");
    }
    const target = command.target;
    if (!isAutomationTarget(target)) throw new Error("Prepare an activity with a valid cumulative target first.");
    if (target.expiresAt <= Date.now()) throw new Error("The activity preparation expired. Prepare it again.");
    const pathId = /\/PATH_(\d+)\/?$/u.exec(new URL(runtime.url()).pathname)?.[1];
    if (pathId !== target.activityId) throw new Error("The opened activity does not match the prepared activity.");
    const adapter = createAdapter();
    const activity = adapter.readActivity();
    if (activity.activityId !== target.activityId ||
      (Object.keys(target.identity) as Array<keyof typeof target.identity>).some((field) => activity.identity[field] !== target.identity[field])) {
      throw new Error("The activity's canonical identity does not match the preparation.");
    }
    const index = activity.exercises.findIndex((exercise) => exercise.stepId === activity.currentStepId);
    if (index < 0) throw new Error("The current exercise could not be identified.");
    const exercises = activity.exercises.slice(index);
    if (new Set(exercises.map((exercise) => exercise.stepId)).size !== exercises.length) {
      throw new Error("The activity contains duplicate exercise groups.");
    }
    const current: Run = {
      adapter, activity, exercises, index: 0,
      controller: new AbortController(), lastSample: runtime.now(), timer: null, advancingTo: null,
      recovering: false, recoveries: 0,
      status: {
        state: "saving", documentUrl: activity.documentUrl, activityId: activity.activityId,
        exerciseIndex: 1, exerciseCount: exercises.length, stepId: exercises[0].stepId,
        elapsedMs: 0, durationMs: 0, targetTotalTimeMs: target.targetTotalTimeMs, recordedTimeMs: null,
        remainingMs: 0, error: null,
      },
    };
    runtime.storage.setItem(AutomationLeaseStorageKey, "true");
    run = current;
    try {
      publish(current);
      await runtime.prepare(activity, current.controller.signal);
      assertBound(current);
      const recordedTime = await adapter.readRecordedTime(current.controller.signal);
      assertBound(current);
      if (!Number.isSafeInteger(recordedTime) || recordedTime < 0) throw new Error("The server's recorded activity time is unavailable.");
      current.status.recordedTimeMs = recordedTime;
      const missing = Math.max(0, target.targetTotalTimeMs - recordedTime);
      current.status.durationMs = missing;
      if (missing === 0) {
        finish(current, "completed", null);
        return { ...current.status };
      }
      current.status.remainingMs = allocateAutomationWait(missing, exercises.map((exercise) => exercise.speech ? 0 : exercise.challenges))[0];
      adapter.keepAlive();
      current.status.state = "running";
      current.lastSample = runtime.now();
      publish(current);
      schedule(current);
      return { ...current.status };
    } catch (cause) {
      if (run === current) finish(current, "failed", cause instanceof Error ? cause.message : String(cause));
      throw cause;
    }
  }

  return {
    activity: () => createAdapter().readActivity(),
    async command(command: AutomationCommand): Promise<AutomationStatus | null> {
      if (command.action === "status") return run === null ? previous && { ...previous } : { ...run.status };
      if (typeof command.expectedUrl !== "string" || command.expectedUrl !== runtime.url()) {
        throw new Error("The page changed. Reopen controls on the intended activity.");
      }
      if (command.action === "start") {
        const priorStatus = previous;
        try {
          return await start(command);
        } catch (cause) {
          if (run === null && previous === priorStatus && isAutomationTarget(command.target)) {
            previous = {
              state: "failed", documentUrl: runtime.url(), activityId: command.target.activityId,
              exerciseIndex: 0, exerciseCount: 0, stepId: "", elapsedMs: 0, durationMs: 0,
              targetTotalTimeMs: command.target.targetTotalTimeMs, recordedTimeMs: null, remainingMs: 0,
              error: cause instanceof Error ? cause.message : String(cause),
            };
            runtime.storage.setItem(AutomationStatusStorageKey, JSON.stringify(previous));
            runtime.onStatusChange?.(previous);
          }
          throw cause;
        }
      }
      const current = run;
      if (current === null) return previous && { ...previous };
      if (command.action === "stop") {
        if (current.status.state === "running") sample(current);
        finish(current, "stopped", null);
        return previous && { ...previous };
      }
      try {
        const drifted = inspectBound(current);
        if (drifted) {
          if (current.status.state === "saving") throw new Error("The current exercise changed. Automation stopped.");
          beginRecovery(current);
          if (run !== current) return previous && { ...previous };
        }
        if (command.action === "pause") {
          if (current.status.state === "saving") throw new Error("Wait for the current save to finish before pausing, or use Stop.");
          if (current.status.state === "running") {
            sample(current);
            if (current.timer !== null) runtime.cancel(current.timer);
            current.timer = null;
            current.adapter.pause();
            current.status.state = "paused";
            schedule(current);
          }
        } else if (command.action === "resume") {
          if (current.status.state === "paused") {
            if (current.timer !== null) runtime.cancel(current.timer);
            current.timer = null;
            if (!current.recovering) current.adapter.keepAlive();
            current.lastSample = runtime.now();
            current.status.state = "running";
            schedule(current);
          }
        } else {
          throw new Error("Unknown automation command.");
        }
        publish(current);
        return { ...current.status };
      } catch (cause) {
        if (current.status.state !== "saving") finish(current, "failed", cause instanceof Error ? cause.message : String(cause));
        throw cause;
      }
    },
  };
}


async function waitForNativeActivityReady(signal: AbortSignal): Promise<void> {
  const deadline = performance.now() + 30_000;
  for (;;) {
    signal.throwIfAborted();
    if (prepareAutomationPage() !== null) return;
    const remaining = deadline - performance.now();
    if (remaining <= 0) throw new Error("The native activity did not finish loading within 30 seconds.");
    const { promise, resolve, reject } = Promise.withResolvers<void>();
    const onAbort = (): void => reject(signal.reason);
    const timeout = window.setTimeout(resolve, Math.min(250, remaining));
    signal.addEventListener("abort", onAbort, { once: true });
    try {
      await promise;
      signal.throwIfAborted();
    } finally {
      window.clearTimeout(timeout);
      signal.removeEventListener("abort", onAbort);
    }
  }
}

export function installActivityAutomationHook(): void {
  const host = globalThis as unknown as Record<string, unknown>;
  if (host[AutomationHookKey] !== undefined) return;
  // Runs never resume implicitly after navigation or a reload.
  sessionStorage.removeItem(AutomationLeaseStorageKey);
  const queueHost: AutomationQueueHost = {
    storage: sessionStorage,
    now: () => Date.now(),
    randomId: () => crypto.randomUUID(),
    preferContinue: preferAutomationContinue,
    navigate: navigateNative,
    dispatchPrepared: () => { dispatchEvent(new Event(AutomationPrepareEvent)); },
    dispatchTopUpToggle: () => { dispatchEvent(new Event(PathScoreToggleEvent)); },
  };
  const queueStatusHandler = createAutomationQueueStatusHandler({
    storage: sessionStorage,
    schedule: (callback, delayMs) => window.setTimeout(callback, delayMs),
    advance: (completedActivityId) => advanceAutomationQueue(queueHost, completedActivityId),
  });
  let backgroundActive = false;
  const api = createActivityAutomation(createAutomationPageAdapter, {
    storage: sessionStorage,
    now: () => performance.now(),
    url: () => location.href,
    schedule: (callback, delay) => window.setTimeout(callback, delay),
    cancel: (handle) => window.clearTimeout(handle),
    onStatusChange(status): void {
      // Read the queue before the handler schedules its advance, which consumes the next item.
      const queuePending = sessionStorage.getItem(AutomationQueueStorageKey) !== null;
      const session = readAutomationSession(sessionStorage.getItem(AutomationSessionStorageKey));
      const nextSession = nextAutomationSession(session, status, queuePending, Date.now());
      if (nextSession !== session && nextSession !== null) sessionStorage.setItem(AutomationSessionStorageKey, JSON.stringify(nextSession));
      queueStatusHandler(status);
      const active = status.state === "running" || status.state === "saving";
      if (active === backgroundActive) return;
      backgroundActive = active;
      dispatchEvent(new CustomEvent(AutomationBackgroundEvent, { detail: active }));
    },
    async prepare(activity, signal): Promise<void> {
      sessionStorage.setItem(PathScorePayloadEnabledStorageKey, "false");
      sessionStorage.removeItem(PathScorePendingTargetStorageKey);
      dispatchEvent(new Event(PathScoreToggleEvent));
      const drain = host[PathScoreDrainKey];
      if (typeof drain === "function") {
        const { promise: interrupted, reject } = Promise.withResolvers<never>();
        const onAbort = (): void => reject(signal.reason);
        signal.addEventListener("abort", onAbort, { once: true });
        const timeout = window.setTimeout(() => reject(new Error("Pending timing did not finish. Stop and refresh before retrying.")), 15_000);
        try {
          await Promise.race([drain(activity.identity), interrupted]);
        } finally {
          window.clearTimeout(timeout);
          signal.removeEventListener("abort", onAbort);
        }
      }
      signal.throwIfAborted();
      await waitForNativeActivityReady(signal);
    },
  });
  const installedApi = Object.assign(api, {
    preferContinue: preferAutomationContinue,
    startQueue(serializedItems: string): void {
      let items: unknown;
      try {
        items = JSON.parse(serializedItems);
      } catch {
        throw new Error("The activity automation queue was invalid.");
      }
      startAutomationQueue(queueHost, items);
    },
  });
  host[AutomationHookKey] = installedApi;
  installAutomationOverlay(installedApi);
  installPreparedAutomation(installedApi, {
    storage: sessionStorage,
    url: () => location.href,
    now: () => Date.now(),
    schedule: (callback, delay) => window.setTimeout(callback, delay),
    cancel: (handle) => window.clearTimeout(handle),
    addEventListener: (type, callback) => addEventListener(type, callback),
    removeEventListener: (type, callback) => removeEventListener(type, callback),
    prepareNative: prepareAutomationPage,
  });
  addEventListener("pagehide", () => {
    void api.command({ action: "stop", expectedUrl: location.href }).catch(() => undefined);
  });
}
