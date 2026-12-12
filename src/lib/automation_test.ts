import { allocateAutomationWait, createActivityAutomation, type AutomationRuntime } from "./automation.ts";
import {
  AutomationLeaseStorageKey,
  AutomationStatusStorageKey,
  ValidationLeaseStorageKey,
  type AutomationActivity,
  type AutomationAPI,
  type AutomationExercise,
  type AutomationPageAdapter,
  type AutomationStatus,
  type AutomationTarget,
} from "./activity_automation.ts";

function assert(value: unknown, message: string): asserts value {
  if (!value) throw new Error(message);
}

async function rejects(action: () => unknown, message: string): Promise<void> {
  try { await action(); } catch (error) {
    assert(error instanceof Error && error.message.includes(message), `Expected ${message}; got ${String(error)}`);
    return;
  }
  throw new Error(`Expected failure: ${message}`);
}

async function flush(): Promise<void> {
  for (let index = 0; index < 12; index++) await Promise.resolve();
}

interface Harness {
  api: AutomationAPI;
  storage: Map<string, string>;
  activity: AutomationActivity;
  target: AutomationTarget;
  saves: string[];
  advances: string[];
  returns: string[];
  runtime: AutomationRuntime;
  start(): Promise<AutomationStatus | null>;
  status(): Promise<AutomationStatus | null>;
  control(action: "pause" | "resume" | "stop"): Promise<AutomationStatus | null>;
  setUrl(value: string): void;
  setError(value: string): void;
  failSave(value: string): void;
  setSaveGate(value: Promise<void>): void;
  setPrepareGate(value: Promise<void>): void;
  setReturnGate(value: Promise<void>): void;
  failReturn(value: string): void;
  setReturnDrifts(value: number): void;
  setRecordedTime(value: number): void;
  setSaveBonus(value: number): void;
  setSaveResult(value: number): void;
  readonly signal: AbortSignal | undefined;
  readonly keepalives: number;
  readonly restores: number;
  readonly pauses: number;
  readonly timerCount: number;
  advanceTime(milliseconds: number): Promise<void>;
}

function harness(weights = [1, 3], speechIndexes: number[] = []): Harness {
  const storage = new Map<string, string>();
  const activity: AutomationActivity = {
    documentUrl: "https://totale.rosettastone.com/course/course/PATH_1", activityId: "1",
    identity: { course: "course", unit_index: "0", lesson_index: "0", path_type: "review", occurrence: "1" },
    exercises: weights.map((challenges, index) => ({ index, challenges, speech: speechIndexes.includes(index), stepId: `step-${index}` })),
    currentStepId: "step-0",
  };
  const target: AutomationTarget = {
    activityId: activity.activityId, identity: { ...activity.identity }, targetTotalTimeMs: 9 * 60_000,
    intentId: "prepared-activity", expiresAt: Date.now() + 15 * 60_000,
  };
  let recordedTime = 8 * 60_000;
  let saveBonus = 0;
  let saveResult: number | undefined;
  let nativeStart: number | null = null;
  let accumulatedNativeTime = 0;
  let now = 0;
  let url = activity.documentUrl;
  let healthError: string | null = null;
  let keepalives = 0;
  let restores = 0;
  let pauses = 0;
  let nextTimer = 0;
  let saveGate: Promise<void> = Promise.resolve();
  let prepareGate: Promise<void> = Promise.resolve();
  let returnGate: Promise<void> = Promise.resolve();
  let saveError: string | null = null;
  let returnError: string | null = null;
  let returnDrifts = 0;
  let lastSignal: AbortSignal | undefined;
  const timers = new Map<number, { at: number; callback: () => void }>();
  const saves: string[] = [];
  const advances: string[] = [];
  const returns: string[] = [];
  const adapter: AutomationPageAdapter = {
    readActivity() {
      if (healthError !== null) throw new Error(healthError);
      return structuredClone(activity);
    },
    readRecordedTime(signal) {
      signal.throwIfAborted();
      return Promise.resolve(recordedTime);
    },
    keepAlive() { keepalives++; nativeStart ??= now; },
    pause() {
      pauses++;
      if (nativeStart !== null) accumulatedNativeTime += now - nativeStart;
      nativeStart = null;
    },
    restore() { restores++; },
    async save(exercise: AutomationExercise, signal: AbortSignal) {
      saves.push(exercise.stepId);
      lastSignal = signal;
      const nativeDelta = accumulatedNativeTime + (nativeStart === null ? 0 : now - nativeStart);
      accumulatedNativeTime = 0;
      nativeStart = now;
      await saveGate;
      signal.throwIfAborted();
      if (saveError !== null) throw new Error(saveError);
      recordedTime = saveResult ?? recordedTime + nativeDelta + saveBonus;
      return recordedTime;
    },
    advance(exercise, signal) {
      signal.throwIfAborted();
      advances.push(exercise.stepId);
      activity.currentStepId = exercise.stepId;
      return Promise.resolve();
    },
    async returnTo(exercise: AutomationExercise, signal: AbortSignal) {
      returns.push(exercise.stepId);
      await returnGate;
      signal.throwIfAborted();
      if (returnError !== null) throw new Error(returnError);
      if (returnDrifts > 0) {
        returnDrifts--;
        activity.currentStepId = exercise.stepId === "step-0" ? "step-1" : "step-0";
      } else {
        activity.currentStepId = exercise.stepId;
      }
    },
  };
  const runtime: AutomationRuntime = {
    storage: {
      getItem: (key) => storage.get(key) ?? null,
      setItem: (key, value) => { storage.set(key, value); },
      removeItem: (key) => { storage.delete(key); },
    },
    now: () => now,
    url: () => url,
    schedule(callback, delay) {
      const handle = ++nextTimer;
      timers.set(handle, { at: now + delay, callback });
      return handle;
    },
    cancel(handle) { timers.delete(handle); },
    async prepare(_activity, signal) { await prepareGate; signal.throwIfAborted(); },
  };
  const api = createActivityAutomation(() => adapter, runtime);
  return {
    api, storage, activity, target, saves, advances, returns, runtime,
    start: () => api.command({ action: "start", expectedUrl: url, target }),
    status: () => api.command({ action: "status" }),
    control: (action: "pause" | "resume" | "stop") => api.command({ action, expectedUrl: url }),
    setUrl(value: string) { url = value; },
    setError(value: string) { healthError = value; },
    failSave(value: string) { saveError = value; },
    setSaveGate(value: Promise<void>) { saveGate = value; },
    setPrepareGate(value: Promise<void>) { prepareGate = value; },
    setReturnGate(value: Promise<void>) { returnGate = value; },
    failReturn(value: string) { returnError = value; },
    setReturnDrifts(value: number) { returnDrifts = value; },
    setRecordedTime(value) { recordedTime = value; },
    setSaveBonus(value) { saveBonus = value; },
    setSaveResult(value) { saveResult = value; },
    get signal() { return lastSignal; },
    get keepalives() { return keepalives; },
    get restores() { return restores; },
    get pauses() { return pauses; },
    get timerCount() { return timers.size; },
    async advanceTime(milliseconds: number) {
      const end = now + milliseconds;
      for (;;) {
        const due = [...timers].filter(([, timer]) => timer.at <= end).sort((a, b) => a[1].at - b[1].at)[0];
        if (due === undefined) break;
        now = due[1].at;
        timers.delete(due[0]);
        due[1].callback();
        await flush();
      }
      now = end;
      await flush();
    },
  };
}

Deno.test("automation allocates real waits by question count and conserves integer duration", () => {
  assert(JSON.stringify(allocateAutomationWait(60_000, [1, 3])) === "[15000,45000]", "Incorrect weighting");
  assert(JSON.stringify(allocateAutomationWait(60_000, [0, 1, 0])) === "[0,60000,0]", "Speech groups should pass their time to non-speech groups");
  assert(JSON.stringify(allocateAutomationWait(60_000, [0, 0])) === "[0,0]", "All-speech time should remain unallocated");
  const shares = allocateAutomationWait(60_001, [1, 1, 1]);
  assert(shares.reduce((sum, share) => sum + share, 0) === 60_001, "Lost rounding milliseconds");
  assert(allocateAutomationWait(14_400_000, [1])[0] === 14_400_000, "Rejected the maximum supported wait");
});

Deno.test("automation rejects invalid waits and exercise counts", async () => {
  for (const duration of [0, -1, NaN, Infinity, 14_400_001]) {
    await rejects(() => allocateAutomationWait(duration, [1]), "duration");
  }
  for (const weights of [[], [-1], [1.5], [NaN]]) {
    await rejects(() => allocateAutomationWait(60_000, weights), "exercise groups");
  }
});

Deno.test("automation waits, saves exactly once per group, advances only after save, and never starts another activity", async () => {
  const h = harness();
  await h.start();
  await h.advanceTime(14_999);
  assert(h.saves.length === 0, "Saved before group wait");
  await h.advanceTime(1);
  assert(h.saves.join() === "step-0" && h.advances.join() === "step-1", "First group not saved and advanced");
  await h.advanceTime(45_000);
  assert(h.saves.join() === "step-0,step-1", "Groups duplicated or missed");
  assert(h.advances.join() === "step-1", "Advanced beyond this activity");
  assert((await h.status())?.state === "completed", "Not completed");
  assert(h.restores === 1 && h.timerCount === 0 && !h.storage.has(AutomationLeaseStorageKey), "Leaked keepalive/lease");
});
Deno.test("speech exercises save immediately and pass their wait to the next non-speech exercise", async () => {
  const h = harness([1, 2], [0]);
  const started = await h.start();
  assert(started?.remainingMs === 0, "A speech exercise should have no wait");
  await h.advanceTime(0);
  const status = await h.status();
  assert(h.saves.join() === "step-0" && h.advances.join() === "step-1", "The speech exercise should save before advancing");
  assert(status?.stepId === "step-1" && status.remainingMs === 60_000, "The remaining wait should move to the non-speech exercise");
  await h.advanceTime(59_999);
  assert(h.saves.join() === "step-0", "The non-speech exercise should wait for its redistributed time");
  await h.advanceTime(1);
  assert(h.saves.join() === "step-0,step-1", "The non-speech exercise should save after waiting");
});

Deno.test("all-speech remaining exercises receive zero waits and end with the usual shortfall", async () => {
  const h = harness([1, 2], [0, 1]);
  assert((await h.start())?.remainingMs === 0, "All-speech time should not be allocated to the current exercise");
  await h.advanceTime(0);
  const status = await h.status();
  assert(h.saves.join() === "step-0,step-1", "All-speech exercises should save without waiting");
  assert(status?.state === "failed" && status.error?.includes("ended before its time target"), "The remaining target shortfall should still be reported");
});


Deno.test("automation starts at current group and does not replay earlier groups", async () => {
  const h = harness();
  h.activity.currentStepId = "step-1";
  const status = await h.start();
  assert(status?.exerciseCount === 1 && status.remainingMs === 60_000, "Included prior exercises");
  await h.advanceTime(60_000);
  assert(h.saves.join() === "step-1", "Replayed prior exercise");
});

Deno.test("pause stops keepalive and elapsed waiting; resume does not count paused time", async () => {
  const h = harness();
  await h.start();
  await h.advanceTime(10_000);
  await h.control("pause");
  const keepalives = h.keepalives;
  await h.advanceTime(120_000);
  assert(h.keepalives === keepalives && h.saves.length === 0 && h.pauses === 1, "Paused run kept working");
  assert((await h.status())?.remainingMs === 5_000, "Counted paused time");
  await h.control("resume");
  await h.advanceTime(5_000);
  assert(h.saves.join() === "step-0", "Resume lost remaining wait");
  await h.control("stop");
});

Deno.test("stop during a save aborts further work even if the outstanding save later settles", async () => {
  const h = harness();
  const gate = Promise.withResolvers<void>();
  h.setSaveGate(gate.promise);
  await h.start();
  await h.advanceTime(15_000);
  assert((await h.status())?.state === "saving", "Save not pending");
  await rejects(() => h.control("pause"), "current save");
  await h.control("stop");
  assert(h.signal?.aborted, "In-flight work not cancelled");
  gate.resolve();
  await flush();
  await h.advanceTime(60_000);
  assert(h.saves.join() === "step-0" && h.advances.length === 0, "Stopped run advanced or repeated a write");
  assert((await h.status())?.state === "stopped" && h.restores === 1, "Late completion changed terminal state");
});

Deno.test("failed or uncertain save stops without retrying", async () => {
  const h = harness();
  h.failSave("HTTP 503");
  await h.start();
  await h.advanceTime(60_000);
  assert(h.saves.join() === "step-0" && h.advances.length === 0, "Retried failed save or advanced");
  assert((await h.status())?.error === "HTTP 503" && h.restores === 1, "Failure not surfaced and cleaned up");
});

Deno.test("navigation, unknown exercises, changed identity, offline and page errors stop the run", async () => {
  const mutations = [
    (h: Harness) => h.setUrl("https://totale.rosettastone.com/"),
    (h: Harness) => { h.activity.currentStepId = "unknown-step"; },
    (h: Harness) => { h.activity.identity.lesson_index = "99"; },
    (h: Harness) => h.setError("Offline"),
    (h: Harness) => h.setError("Unexpected dialog"),
  ];
  for (const mutate of mutations) {
    const h = harness();
    await h.start();
    mutate(h);
    await h.advanceTime(1_000);
    assert((await h.status())?.state === "failed" && h.saves.length === 0 && h.restores === 1, "Unsafe state did not stop run");
  }
});
Deno.test("same-activity exercise drift recovers and counts real native time while returning", async () => {
  const h = harness();
  await h.start();
  await h.advanceTime(10_000);
  const keepalives = h.keepalives;
  const gate = Promise.withResolvers<void>();
  h.setReturnGate(gate.promise);
  h.activity.currentStepId = "step-1";
  await h.advanceTime(1_000);
  assert(h.returns.join() === "step-0" && h.saves.length === 0, "Drift did not return to the expected group before saving");
  assert(h.keepalives === keepalives, "Kept the page alive on a mismatched native step");
  await h.advanceTime(10_000);
  const recovering = await h.status();
  assert(recovering?.elapsedMs === 15_000 && recovering.remainingMs === 0 && h.saves.length === 0, "Recovery stopped waiting or saved while navigation was pending");
  gate.resolve();
  await flush();
  await h.advanceTime(1);
  const firstSave = await h.status();
  assert(h.saves.join() === "step-0" && (firstSave?.recordedTimeMs ?? 0) > 8 * 60_000 + 15_000, "The expected group did not save its full native elapsed time");
  await h.advanceTime(firstSave?.remainingMs ?? 0);
  assert(h.saves.join() === "step-0,step-1" && (await h.status())?.state === "completed", "Recovered automation did not finish the expected exercise groups");
});

Deno.test("exercise drift while paused returns to the bound group without resuming the timer", async () => {
  const h = harness();
  await h.start();
  await h.control("pause");
  const keepalives = h.keepalives;
  h.activity.currentStepId = "step-1";
  await h.advanceTime(1_000);
  assert(h.returns.join() === "step-0" && h.activity.currentStepId === "step-0", "Paused drift was not recovered");
  assert((await h.status())?.state === "paused" && h.keepalives === keepalives, "Recovery resumed or kept alive a paused run");
});

Deno.test("repeated exercise drift and failed returns stop automation", async () => {
  const repeated = harness();
  repeated.setReturnDrifts(10);
  await repeated.start();
  repeated.activity.currentStepId = "step-1";
  await repeated.advanceTime(7_000);
  assert((await repeated.status())?.error === "Rosetta kept switching exercises; automation stopped.", "Repeated drift did not use the bounded-recovery error");
  assert(repeated.returns.length === 5 && repeated.saves.length === 0, "Recovery exceeded its per-group limit or saved the wrong group");

  const rejected = harness();
  rejected.failReturn("native navigation failed");
  await rejected.start();
  rejected.activity.currentStepId = "step-1";
  await rejected.advanceTime(1_000);
  assert((await rejected.status())?.error === "native navigation failed" && rejected.saves.length === 0, "A rejected return did not fail the run");
});

Deno.test("navigation during pause also releases ownership", async () => {
  const h = harness();
  await h.start();
  await h.control("pause");
  h.setUrl("https://totale.rosettastone.com/");
  await h.advanceTime(1_000);
  assert((await h.status())?.state === "failed" && !h.storage.has(AutomationLeaseStorageKey), "Paused run leaked ownership after navigation");
});

Deno.test("stale popup URLs, duplicate starts, and manual validation ownership cannot start another run", async () => {
  const h = harness();
  await rejects(() => h.api.command({ action: "start", expectedUrl: "https://totale.rosettastone.com/", target: h.target }), "page changed");
  h.storage.set(ValidationLeaseStorageKey, "manual-validation");
  await rejects(() => h.start(), "validation");
  h.storage.delete(ValidationLeaseStorageKey);
  await h.start();
  await rejects(() => h.start(), "current automation");
  await h.control("stop");
});

Deno.test("stop during preparation cannot resurrect a cancelled run", async () => {
  const h = harness();
  const gate = Promise.withResolvers<void>();
  h.setPrepareGate(gate.promise);
  const start = h.start();
  await h.control("stop");
  gate.resolve();
  await start.catch(() => undefined);
  assert((await h.status())?.state === "stopped" && h.keepalives === 0 && h.timerCount === 0, "Cancelled preparation resurrected work");
});

Deno.test("reloading preserves terminal diagnostics but never resumes active automation", async () => {
  const h = harness();
  await h.start();
  const restored = createActivityAutomation(() => { throw new Error("must not create adapter"); }, h.runtime);
  const status = await restored.command({ action: "status" });
  assert(status?.state === "stopped" && status.error?.includes("reloaded"), "Implicitly resumed persisted run");
  assert(h.storage.has(AutomationStatusStorageKey), "Missing diagnostic status");
  await h.control("stop");
});

Deno.test("long browser suspension stops instead of assuming that native timing survived", async () => {
  const h = harness();
  await h.start();
  h.runtime.now = () => 21 * 60_000;
  await h.advanceTime(1_000);
  assert((await h.status())?.error?.includes("suspended") && h.saves.length === 0, "Credited a suspended timer");
});

Deno.test("target mode waits only the fresh missing time, including sub-minute gaps", async () => {
  const h = harness();
  h.target.targetTotalTimeMs = 30 * 60_000;
  h.setRecordedTime(8 * 60_000);
  const status = await h.start();
  assert(status?.durationMs === 22 * 60_000 && status.remainingMs === 330_000, "Ignored cumulative target or baseline");
  await h.control("stop");
  const short = harness();
  short.target.targetTotalTimeMs = 8 * 60_000 + 500;
  await short.start();
  await short.advanceTime(500);
  assert((await short.status())?.state === "completed", "Rejected a sub-minute missing gap");
});

Deno.test("a reached or exceeded target performs no timed work or score writes", async () => {
  for (const total of [9 * 60_000, 10 * 60_000]) {
    const h = harness();
    h.setRecordedTime(total);
    const status = await h.start();
    assert(status?.state === "completed" && status.durationMs === 0, "Started a reached target");
    assert(h.keepalives === 0 && h.saves.length === 0 && h.timerCount === 0, "Did work for a reached target");
  }
});

Deno.test("unreadable baseline, expired preparations and wrong identities cannot start timed work", async () => {
  const unknown = harness();
  unknown.setRecordedTime(NaN);
  await rejects(() => unknown.start(), "unavailable");
  assert(unknown.keepalives === 0 && unknown.saves.length === 0, "Assumed unreadable time was zero");
  const expired = harness();
  expired.target.expiresAt = Date.now() - 1;
  await rejects(() => expired.start(), "expired");
  const wrong = harness();
  wrong.target.identity.lesson_index = "99";
  await rejects(() => wrong.start(), "canonical identity");
  const wrongPage = harness();
  wrongPage.target.activityId = "2";
  await rejects(() => wrongPage.start(), "does not match");
});

Deno.test("remaining waits shrink after fresh saved totals and stop once the target is met", async () => {
  const h = harness();
  h.setSaveBonus(5_000);
  await h.start();
  await h.advanceTime(15_000);
  assert((await h.status())?.remainingMs === 40_000, "Did not recalculate remaining time after a native save");
  await h.advanceTime(40_000);
  assert((await h.status())?.state === "completed", "Did not finish from verified totals");
  const early = harness();
  early.setSaveBonus(50_000);
  await early.start();
  await early.advanceTime(15_000);
  assert((await early.status())?.state === "completed" && early.advances.length === 0, "Advanced after the target was already met");
});

Deno.test("an unmet target at the final group reports shortfall without extra saves", async () => {
  const h = harness([1]);
  h.setSaveResult(9 * 60_000 - 1);
  await h.start();
  await h.advanceTime(60_000);
  assert((await h.status())?.error?.includes("before its time target") && h.saves.length === 1, "Forced a catch-up save or hid shortfall");
});
