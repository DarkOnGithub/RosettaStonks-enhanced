import { createActivityAutomation } from "./automation.ts";
import { installPreparedAutomation } from "./automation_preparation.ts";
import {
  AutomationPendingTargetStorageKey, AutomationPrepareEvent, type AutomationActivity,
  type AutomationTarget, type AutomationPageAdapter,
  type AutomationAPI,
} from "./activity_automation.ts";

function assert(value: unknown, message: string): asserts value { if (!value) throw new Error(message); }
async function flush(): Promise<void> { for (let index = 0; index < 24; index++) await Promise.resolve(); }

interface PreparedFixture {
  api: AutomationAPI;
  storage: Map<string, string>;
  target: AutomationTarget;
  arm(value?: unknown): void;
  clear(): void;
  load(activityId?: string): void;
  makeLoading(): void;
  hide(): void;
  readonly keepalives: number;
  readonly saves: number;
  readonly timerCount: number;
  readonly nativePreparationChecks: number;
  advance(milliseconds: number): Promise<void>;
  close(): Promise<void>;
}

function fixture(): PreparedFixture {
  const storage = new Map<string, string>();
  const events = new Map<string, Set<() => void>>();
  const timers = new Map<number, { at: number; callback: () => void }>();
  let now = 0;
  let handle = 0;
  let url = "https://totale.rosettastone.com/course/course";
  let ready = false;
  let total = 8 * 60_000;
  let keepalives = 0;
  let saves = 0;
  let nativeStart = 0;
  let currentStepId = "step-0";
  let nativePreparationChecks = 0;
  const identity = { course: "course", unit_index: "0", lesson_index: "0", path_type: "review", occurrence: "1" };
  const target: AutomationTarget = { activityId: "1", identity, targetTotalTimeMs: 9 * 60_000, intentId: "prepared", expiresAt: Date.now() + 60_000 };
  const memory = {
    getItem: (key: string) => storage.get(key) ?? null,
    setItem: (key: string, value: string) => { storage.set(key, value); },
    removeItem: (key: string) => { storage.delete(key); },
  };
  const schedule = (callback: () => void, delay: number): number => { const id = ++handle; timers.set(id, { at: now + delay, callback }); return id; };
  const cancel = (id: number): void => { timers.delete(id); };
  const adapter: AutomationPageAdapter = {
    readActivity(): AutomationActivity {
      if (!ready) throw new Error("Loading native activity");
      return { documentUrl: url, activityId: "1", identity: { ...identity }, currentStepId,
        exercises: [{ stepId: "step-0", index: 0, challenges: 1, speech: false }, { stepId: "step-1", index: 1, challenges: 3, speech: false }] };
    },
    readRecordedTime(signal) { signal.throwIfAborted(); return Promise.resolve(total); },
    keepAlive() { if (keepalives === 0) nativeStart = now; keepalives++; },
    pause() {}, restore() {},
    save(_exercise, signal) { signal.throwIfAborted(); saves++; total += now - nativeStart; nativeStart = now; return Promise.resolve(total); },
    advance(exercise, signal) { signal.throwIfAborted(); currentStepId = exercise.stepId; return Promise.resolve(); },
    returnTo(exercise, signal) { signal.throwIfAborted(); currentStepId = exercise.stepId; return Promise.resolve(); },
  };
  const api = createActivityAutomation(() => adapter, {
    storage: memory, now: () => now, url: () => url, schedule, cancel,
    prepare: (_activity, signal) => { signal.throwIfAborted(); return Promise.resolve(); },
  });
  const dispose = installPreparedAutomation(api, {
    storage: memory, url: () => url, now: () => Date.now(), schedule, cancel,
    addEventListener(type, callback) { if (!events.has(type)) events.set(type, new Set()); events.get(type)!.add(callback); },
    removeEventListener(type, callback) { events.get(type)?.delete(callback); },
    prepareNative(): AutomationActivity | null {
      nativePreparationChecks += 1;
      return ready ? adapter.readActivity() : null;
    },
  });
  return {
    api, storage, target,
    arm(value: unknown = target) { storage.set(AutomationPendingTargetStorageKey, JSON.stringify(value)); for (const listener of events.get(AutomationPrepareEvent) ?? []) listener(); },
    clear() { storage.delete(AutomationPendingTargetStorageKey); for (const listener of events.get(AutomationPrepareEvent) ?? []) listener(); },
    load(activityId = "1") { url = `https://totale.rosettastone.com/course/course/PATH_${activityId}`; ready = true; },
    makeLoading() { ready = false; },
    hide() { for (const listener of events.get("pagehide") ?? []) listener(); },
    get keepalives() { return keepalives; }, get saves() { return saves; }, get timerCount() { return timers.size; },
    get nativePreparationChecks() { return nativePreparationChecks; },
    async advance(milliseconds: number) {
      const end = now + milliseconds;
      for (;;) {
        const due = [...timers].filter(([, timer]) => timer.at <= end).sort((a, b) => a[1].at - b[1].at)[0];
        if (due === undefined) break;
        now = due[1].at; timers.delete(due[0]); due[1].callback(); await flush();
      }
      now = end; await flush();
    },
    async close() { dispose(); await api.command({ action: "stop", expectedUrl: url }); },
  };
}

Deno.test("preparation waits for the matching native activity and readiness, then starts exactly once", async () => {
  const h = fixture();
  assert(h.timerCount === 0, "Unprepared pages were polled");
  h.arm();
  await h.advance(1_000);
  assert(await h.api.command({ action: "status" }) === null, "Started on the curriculum page");
  h.load(); h.makeLoading();
  await h.advance(1_000);
  assert(h.nativePreparationChecks > 0, "matching native preparation should preflight native readiness");
  assert(h.keepalives === 0 && h.storage.has(AutomationPendingTargetStorageKey), "Consumed a not-ready preparation");
  h.load();
  await h.advance(1_000);
  const started = await h.api.command({ action: "status" });
  assert(started?.state === "running" && started.durationMs === 60_000, "Matching ready activity did not use fresh missing time");
  assert(!h.storage.has(AutomationPendingTargetStorageKey), "Preparation was not consumed before startup");
  await h.advance(60_000);
  assert((await h.api.command({ action: "status" }))?.state === "completed" && h.saves === 2, "Prepared workflow did not complete its native saves");
  await h.advance(60_000);
  assert(h.saves === 2, "Consumed preparation automatically restarted");
  await h.close();
});

Deno.test("native preparation polling is cancelled on pagehide before readiness", async () => {
  const h = fixture();
  h.load();
  h.makeLoading();
  h.arm();
  assert(h.timerCount === 1, "an unready matching activity should schedule local readiness polling");
  h.hide();
  await h.advance(5_000);
  assert(h.nativePreparationChecks === 1, "pagehide should stop further native readiness checks");
  assert(h.keepalives === 0 && h.saves === 0, "pagehide must not start an unready activity");
  assert(h.storage.has(AutomationPendingTargetStorageKey), "pagehide should not consume an unready preparation");
  await h.close();
});

Deno.test("turning the mode off or replacing a pending target cannot launch the old preparation", async () => {
  const cancelled = fixture();
  cancelled.arm(); cancelled.clear(); cancelled.load();
  await cancelled.advance(2_000);
  assert(cancelled.keepalives === 0 && cancelled.timerCount === 0, "Disabled mode still started automation");
  await cancelled.close();
  const replaced = fixture();
  replaced.arm();
  replaced.arm({ ...replaced.target, intentId: "replacement", targetTotalTimeMs: 30 * 60_000 });
  replaced.load();
  await replaced.advance(1_000);
  assert((await replaced.api.command({ action: "status" }))?.durationMs === 22 * 60_000, "Started an obsolete target");
  await replaced.close();
});

Deno.test("wrong activities, expired targets and wrong canonical identities never write or keep alive", async () => {
  for (const scenario of ["wrong-page", "expired", "wrong-identity"] as const) {
    const h = fixture();
    h.load(scenario === "wrong-page" ? "2" : "1");
    let target = h.target;
    if (scenario === "expired") target = { ...target, expiresAt: Date.now() - 1 };
    else if (scenario === "wrong-identity") target = { ...target, identity: { ...target.identity, lesson_index: "99" } };
    h.arm(target);
    await flush();
    assert((await h.api.command({ action: "status" }))?.state === "failed", "Unsafe preparation was not rejected");
    assert(h.keepalives === 0 && h.saves === 0 && !h.storage.has(AutomationPendingTargetStorageKey), "Rejected preparation ran or stayed armed");
    await h.close();
  }
});

Deno.test("invalid stored preparations are discarded without polling or native changes", async () => {
  const h = fixture();
  h.load(); h.arm({ activityId: "1", targetTotalTimeMs: -1 });
  await h.advance(1_000);
  assert(h.keepalives === 0 && h.saves === 0 && h.timerCount === 0 && !h.storage.has(AutomationPendingTargetStorageKey), "Invalid target stayed armed");
  await h.close();
});
