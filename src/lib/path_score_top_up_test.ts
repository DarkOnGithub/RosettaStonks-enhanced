import { DOMParser } from "npm:linkedom@0.18.12";
import {
  installPathScoreHook,
  PathScorePayloadEnabledStorageKey,
  PathScorePendingTargetStorageKey,
  PathScoreToggleEvent,
  type PathScoreHookHost,
  type PathScoreTimingTarget,
} from "./path_score.ts";
import {
  verifyPathScoreWrite,
  createPathScoreDistributionState,
  PathScoreVerificationStorageKey,
  type PathScoreActivityIdentity,
  type PathScoreLockManager,
  type PathScoreVerification,
} from "./path_score_verification.ts";

(globalThis as Record<string, unknown>).DOMParser = DOMParser;
const identity: PathScoreActivityIdentity = {
  course: "course-1", unit_index: "1", lesson_index: "2", path_type: "general", occurrence: "1",
};
const url = "https://tracking.rosettastone.com/users/user-1/path_scores?course=course-1&unit_index=1&lesson_index=2&path_type=general&occurrence=1&_method=PUT";

class MemoryStorage {
  values = new Map<string, string>();
  getItem(key: string): string | null { return this.values.get(key) ?? null; }
  setItem(key: string, value: string): void { this.values.set(key, value); }
  removeItem(key: string): void { this.values.delete(key); }
}

class SerialLocks implements PathScoreLockManager {
  private queues = new Map<string, Promise<void>>();
  async request<T>(name: string, callback: () => Promise<T>): Promise<T> {
    const prior = this.queues.get(name) ?? Promise.resolve();
    const next = Promise.withResolvers<void>();
    this.queues.set(name, next.promise);
    await prior;
    try { return await callback(); }
    finally {
      next.resolve();
      if (this.queues.get(name) === next.promise) this.queues.delete(name);
    }
  }
}

function assert(condition: unknown, message: string): asserts condition {
  if (!condition) throw new Error(message);
}

function nativeBody(delta: number, complete = false): string {
  return `<path_score><delta_time>${delta}</delta_time><score_correct>${complete ? 9 : 2}</score_correct><complete>${complete}</complete><updated_at>1</updated_at></path_score>`;
}

interface Backend {
  total: number | null;
  otherTotal: number;
  reads: number;
  writes: Array<{ delta: number; body: string }>;
  failRead: boolean;
  omitRecordAfterWrite: boolean;
  wrongIncrease: boolean;
  changeOther: boolean;
  beforeWrite?: (delta: number) => void | Promise<void>;
  fetch: (input: RequestInfo | URL, init?: RequestInit) => Promise<Response>;
}

function backend(initial: number | null = 0): Backend {
  const state: Backend = {
    total: initial, otherTotal: 7, reads: 0,
    writes: [],
    failRead: false, omitRecordAfterWrite: false, wrongIncrease: false, changeOther: false,
    fetch,
  };
  async function fetch(input: RequestInfo | URL, init?: RequestInit): Promise<Response> {
    const request = input instanceof Request && init === undefined ? input : new Request(input, init);
    if (request.method === "GET") {
      state.reads++;
      if (state.failRead) return new Response("failed", { status: 401 });
      const selected = state.total === null ? "" : `<path_score><course>course-1</course><unit_index>1</unit_index><lesson_index>2</lesson_index><path_type>general</path_type><occurrence>1</occurrence><total_time>${state.total}</total_time></path_score>`;
      return new Response(`<path_scores>${selected}<path_score><course>course-1</course><unit_index>1</unit_index><lesson_index>3</lesson_index><path_type>general</path_type><occurrence>1</occurrence><total_time>${state.otherTotal}</total_time></path_score></path_scores>`);
    }
    const body = await request.text();
    const delta = Number(/<delta_time>(\d+)<\/delta_time>/.exec(body)?.[1]);
    assert(Number.isSafeInteger(delta), "sent invalid native XML");
    state.writes.push({ delta, body });
    await state.beforeWrite?.(delta);
    if (!state.omitRecordAfterWrite) state.total = (state.total ?? 0) + Math.min(delta, 480_000) - (state.wrongIncrease ? 1 : 0);
    if (state.changeOther) state.otherTotal++;
    return new Response("saved");
  }
  return state;
}


function latest(storage: MemoryStorage): PathScoreVerification {
  const records = JSON.parse(storage.getItem(PathScoreVerificationStorageKey) ?? "[]") as PathScoreVerification[];
  assert(records.length > 0, "missing timing evidence");
  return records[records.length - 1];
}

async function runTarget(state: Backend, target: number, storage = new MemoryStorage(), extra = {}) {
  await verifyPathScoreWrite({
    request: new Request(url, { method: "POST", body: nativeBody(1_000) }),
    activityId: "123", lessonKey: "lesson-1", targetTotalTimeMs: target,
    distribution: createPathScoreDistributionState(),
    exercise: { stepId: "step-1", completedChallenges: 1, totalChallenges: 1, activityTotalChallenges: 1 },
    storage, fetch: state.fetch, locks: new SerialLocks(), requireLock: true, ...extra,
  });
  return storage;
}


function hookHost(state: Backend, locks = new SerialLocks()) {
  const storage = new MemoryStorage();
  const listeners = new Map<string, () => void>();
  const location = new URL("https://totale.rosettastone.com/course/course-1/unit/1/PATH_123");
  const host: PathScoreHookHost = {
    location, sessionStorage: storage, navigator: { locks }, fetch: state.fetch,
    history: {
      pushState(_data, _title, path): void { if (path !== undefined && path !== null) location.href = new URL(path, location).href; },
      replaceState(_data, _title, path): void { if (path !== undefined && path !== null) location.href = new URL(path, location).href; },
    },
    addEventListener(type, listener): void { listeners.set(type, listener); },
  };
  const target: PathScoreTimingTarget = {
    activityId: "123", lessonKey: "lesson-1", identity, intentId: crypto.randomUUID(),
    targetTotalTimeMs: 240_000, expiresAt: Date.now() + 60_000,
  };
  storage.setItem(PathScorePayloadEnabledStorageKey, "true");
  storage.setItem(PathScorePendingTargetStorageKey, JSON.stringify(target));
  installPathScoreHook(host);
  return { host, storage, listeners, target };
}


Deno.test("5-minute target already at 8m10s forwards only real native time", async () => {
  const state = backend(490_000);
  await runTarget(state, 300_000);
  assert(state.writes.length === 1 && state.writes[0].body === nativeBody(1_000), "added artificial time above target");
  assert(state.total === 491_000, "suppressed real native elapsed time");
});


Deno.test("failed baseline and unavailable lock preserve native writes without artificial credit", async () => {
  const unreadable = backend();
  unreadable.failRead = true;
  const failedRead = await runTarget(unreadable, 240_000);
  assert(unreadable.writes.length === 1 && unreadable.writes[0].delta === 1_000, "modified an unreadable baseline");
  assert(latest(failedRead).status === "unavailable", "claimed unreadable baseline was verified");
  const unlocked = backend();
  const failedLock = await runTarget(unlocked, 240_000, new MemoryStorage(), { locks: undefined });
  assert(unlocked.reads === 0 && unlocked.writes.length === 1 && unlocked.writes[0].delta === 1_000, "wrote artificial time without a lock");
  assert(latest(failedLock).status === "unavailable", "claimed unlocked target was credited");
});

Deno.test("missing baseline forwards native time and records unavailable evidence", async () => {
  const state = backend(null);
  const storage = await runTarget(state, 240_000);
  assert(state.writes.length === 1 && state.writes[0].delta === 1_000, "added artificial time without a baseline");
  assert(latest(storage).status === "unavailable", "claimed missing baseline was verified");
});

Deno.test("mismatched increase or another changed activity stops the batch immediately", async () => {
  for (const otherChanged of [false, true]) {
    const state = backend();
    state.wrongIncrease = !otherChanged;
    state.changeOther = otherChanged;
    const storage = await runTarget(state, 1_300_000);
    assert(state.writes.length === 1 && state.reads === 2, "retried or continued after uncertain credit");
    assert(latest(storage).status === "mismatch", "claimed a mismatch was verified");
  }
});


Deno.test("uncorrelated native saves never invent timed exercise contributions", async () => {
  const state = backend();
  const { host, storage } = hookHost(state);
  await host.fetch(url, { method: "POST", body: nativeBody(0) });
  await host.fetch(url, { method: "POST", body: nativeBody(1_000) });
  assert(state.writes.map((write) => write.delta).join() === "0,1000", "inflated a native save without exercise metadata");
  assert(state.reads === 0, "queried timing without a matching exercise save");
  assert(storage.getItem(PathScoreVerificationStorageKey) === null, "claimed an uncorrelated contribution was verified");
});

Deno.test("two tabs share a lock and re-read the target instead of crediting it twice", async () => {
  const state = backend();
  const locks = new SerialLocks();
  await Promise.all([
    runTarget(state, 240_000, new MemoryStorage(), { locks }),
    runTarget(state, 240_000, new MemoryStorage(), { locks }),
  ]);
  assert(state.writes.map((write) => write.delta).join() === "240000,1000", "duplicate cross-tab top-up");
  assert(state.total === 241_000, "did not preserve only the second tab's native elapsed time");
});

Deno.test("native completion stays behind an in-flight batch after leaving the activity or disabling timing", async () => {
  for (const leave of [true, false]) {
    const state = backend();
    const { host, storage, listeners } = hookHost(state);
    const arrived = Promise.withResolvers<void>();
    const release = Promise.withResolvers<void>();
    state.beforeWrite = async () => {
      if (state.writes.length === 1) { arrived.resolve(); await release.promise; }
    };
    const timing = host.fetch(url, { method: "POST", body: nativeBody(1_000) });
    await arrived.promise;
    if (leave) host.history.pushState(null, "", "/course/course-1/unit/1");
    else {
      storage.setItem(PathScorePayloadEnabledStorageKey, "false");
      listeners.get(PathScoreToggleEvent)?.();
    }
    const completion = host.fetch(url, { method: "POST", body: nativeBody(0, true) });
    const tick = Promise.withResolvers<void>();
    setTimeout(tick.resolve, 20);
    await tick.promise;
    assert(state.writes.length === 1, "completion overtook the timing write");
    release.resolve();
    await Promise.all([timing, completion]);
    assert(state.writes.at(1)?.body === nativeBody(0, true) && state.writes.at(2) === undefined, "dropped or rewrote native completion");
  }
});

Deno.test("Request inputs preserve zero-time and completion bodies through passthrough", async () => {
  const state = backend();
  const { host } = hookHost(state);
  for (const body of [nativeBody(0), nativeBody(1_000), nativeBody(0, true)]) {
    await host.fetch(new Request(url, { method: "POST", body }));
  }
  assert(state.writes.map((write) => write.delta).join() === "0,1000,0", "lost a Request body or inflated unpaired timing");
  assert(state.writes.at(2)?.body === nativeBody(0, true), "lost completion fields from a Request input");
});
