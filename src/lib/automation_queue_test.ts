import {
  AutomationLeaseStorageKey,
  AutomationPendingTargetStorageKey,
  ValidationLeaseStorageKey,
  type AutomationStatus,
} from "./activity_automation.ts";
import {
  advanceAutomationQueue,
  AutomationQueueErrorStorageKey,
  AutomationQueueStorageKey,
  normalizeAutomationQueueSelection,
  startAutomationQueue,
  type AutomationQueueHost,
  type AutomationQueueItem,
  type AutomationQueueSelectionEntry,
  isAutomationQueue,
  updateAutomationQueueSelection,
} from "./automation_queue.ts";
import {
  PathScorePayloadEnabledStorageKey,
  PathScorePendingTargetStorageKey,
} from "./path_score.ts";
import { createAutomationQueueStatusHandler } from "./automation.ts";

function assert(condition: unknown, message: string): asserts condition {
  if (!condition) throw new Error(message);
}

function assertEquals<T>(actual: T, expected: T): void {
  if (actual !== expected) throw new Error(`Expected ${String(expected)}, got ${String(actual)}`);
}

const identity = {
  course: "native-course",
  unit_index: "1",
  lesson_index: "2",
  path_type: "Listening",
  occurrence: "1",
};

const first: AutomationQueueItem = {
  activityId: "101",
  title: "First activity",
  identity,
  targetTotalTimeMs: 30 * 60_000,
};

const second: AutomationQueueItem = {
  activityId: "202",
  title: "Second activity",
  identity: { ...identity, course: "native-course-two" },
  targetTotalTimeMs: 20 * 60_000,
};

function host(storage: Map<string, string>, events: string[]): AutomationQueueHost {
  return {
    storage: {
      getItem: (key) => storage.get(key) ?? null,
      setItem: (key, value) => { storage.set(key, value); },
      removeItem: (key) => { storage.delete(key); },
    },
    now: () => 1_200,
    randomId: () => "queued-intent",
    preferContinue: () => {
      events.push("prefer-continue");
      return () => { events.push("restore-continue"); };
    },
    navigate: (path) => { events.push(`navigate:${path}`); },
    dispatchPrepared: () => { events.push("dispatch-prepared"); },
    dispatchTopUpToggle: () => { events.push("disable-top-up"); },
  };
}

Deno.test("advancing the queue persists its remainder and arms before native navigation", () => {
  const storage = new Map([[AutomationQueueStorageKey, JSON.stringify([first, second])]]);
  const events: string[] = [];
  assert(isAutomationQueue([first, second]), "valid activity queue was rejected");
  assert(advanceAutomationQueue(host(storage, events)), "the first queue item did not advance");
  assertEquals(events.join("|"), "prefer-continue|navigate:/course/native-course/PATH_101|dispatch-prepared");
  const remaining = JSON.parse(storage.get(AutomationQueueStorageKey) ?? "null") as AutomationQueueItem[];
  assertEquals(remaining.length, 1);
  assertEquals(remaining[0].title, second.title);
  const target = JSON.parse(storage.get(AutomationPendingTargetStorageKey) ?? "null") as Record<string, unknown>;
  assertEquals(target.activityId, first.activityId);
  assertEquals(target.targetTotalTimeMs, first.targetTotalTimeMs);
  assertEquals(target.intentId, "queued-intent");
  assertEquals(target.expiresAt, 901_200);
  assertEquals(JSON.stringify(target.identity), JSON.stringify(first.identity));
});

Deno.test("advancing skips queued copies of the activity that just completed", () => {
  const storage = new Map([[AutomationQueueStorageKey, JSON.stringify([first, second])]]);
  const events: string[] = [];
  assert(advanceAutomationQueue(host(storage, events), first.activityId), "the queue did not advance past the completed activity");
  assertEquals(events.join("|"), "prefer-continue|navigate:/course/native-course-two/PATH_202|dispatch-prepared");
  assertEquals(storage.has(AutomationQueueStorageKey), false);
  const only = new Map([[AutomationQueueStorageKey, JSON.stringify([first])]]);
  assert(!advanceAutomationQueue(host(only, []), first.activityId), "a queue holding only the completed activity reopened it");
  assertEquals(only.has(AutomationPendingTargetStorageKey), false);
});

Deno.test("starting a queue disarms top-up, clears errors and advances its first item", () => {
  const storage = new Map([
    [AutomationQueueErrorStorageKey, "old error"],
    [PathScorePayloadEnabledStorageKey, "true"],
    [PathScorePendingTargetStorageKey, "old top-up target"],
  ]);
  const events: string[] = [];
  startAutomationQueue(host(storage, events), [first, second]);
  assertEquals(events.join("|"), "disable-top-up|prefer-continue|navigate:/course/native-course/PATH_101|dispatch-prepared");
  assert(!storage.has(AutomationQueueErrorStorageKey), "starting a queue retained its old error");
  assertEquals(storage.get(PathScorePayloadEnabledStorageKey), "false");
  assert(!storage.has(PathScorePendingTargetStorageKey), "starting a queue retained the top-up target");
  const remaining = JSON.parse(storage.get(AutomationQueueStorageKey) ?? "null") as AutomationQueueItem[];
  assertEquals(remaining.length, 1);
  assertEquals(remaining[0].title, second.title);
  const target = JSON.parse(storage.get(AutomationPendingTargetStorageKey) ?? "null") as Record<string, unknown>;
  assertEquals(target.activityId, first.activityId);
});

Deno.test("starting a queue refuses active leases and invalid items without side effects", () => {
  for (const leaseKey of [AutomationLeaseStorageKey, ValidationLeaseStorageKey]) {
    const storage = new Map([
      [leaseKey, "owned"],
      [PathScorePayloadEnabledStorageKey, "true"],
      [PathScorePendingTargetStorageKey, "old top-up target"],
    ]);
    const before = JSON.stringify([...storage]);
    const events: string[] = [];
    let message = "";
    try {
      startAutomationQueue(host(storage, events), [first]);
    } catch (cause) {
      message = cause instanceof Error ? cause.message : String(cause);
    }
    const expectedMessage = leaseKey === AutomationLeaseStorageKey ? "Activity automation" : "Manual validation";
    assert(message.includes(expectedMessage), "an active lease was accepted without a clear refusal");
    assertEquals(JSON.stringify([...storage]), before);
    assertEquals(events.length, 0);
  }

  for (const invalid of [[], [{}]]) {
    const storage = new Map([[PathScorePayloadEnabledStorageKey, "true"]]);
    const before = JSON.stringify([...storage]);
    const events: string[] = [];
    let rejected = false;
    try {
      startAutomationQueue(host(storage, events), invalid);
    } catch {
      rejected = true;
    }
    assert(rejected, "an empty or invalid queue was accepted");
    assertEquals(JSON.stringify([...storage]), before);
    assertEquals(events.length, 0);
  }
});

Deno.test("starting a queue propagates its recorded advance failure", () => {
  const storage = new Map<string, string>();
  const events: string[] = [];
  const queueHost = host(storage, events);
  queueHost.navigate = () => { throw new Error("native navigation failed"); };
  let message = "";
  try {
    startAutomationQueue(queueHost, [first]);
  } catch (cause) {
    message = cause instanceof Error ? cause.message : String(cause);
  }
  assertEquals(message, storage.get(AutomationQueueErrorStorageKey));
});

Deno.test("popup queue selection validation preserves order and deduplicates keys", () => {
  const firstEntry: AutomationQueueSelectionEntry = {
    key: "first-key",
    lessonLabel: "Unit 1 · Lesson 1",
    item: first,
  };
  const secondEntry: AutomationQueueSelectionEntry = {
    key: "second-key",
    lessonLabel: "Unit 2 · Lesson 3",
    item: second,
  };
  const normalized = normalizeAutomationQueueSelection([
    firstEntry,
    { key: "invalid", lessonLabel: "Unit · Lesson", item: {} },
    { ...firstEntry, item: second },
    secondEntry,
  ]);
  assertEquals(normalized.length, 2);
  assertEquals(normalized[0].key, firstEntry.key);
  assertEquals(normalized[1].key, secondEntry.key);

  const added = updateAutomationQueueSelection(normalized, "new-key", {
    ...secondEntry,
    key: "new-key",
  }, true);
  assertEquals(added.length, 3);
  assertEquals(added[2].key, "new-key");
  const deduplicated = updateAutomationQueueSelection(added, "first-key", firstEntry, true);
  assertEquals(deduplicated.length, 3);
  const removed = updateAutomationQueueSelection(deduplicated, "first-key", null, false);
  assertEquals(removed.length, 2);
  assertEquals(removed[0].key, secondEntry.key);
});

Deno.test("invalid and empty queues are discarded without starting an activity", () => {
  const invalidStorage = new Map([[AutomationQueueStorageKey, "not-json"]]);
  const invalidEvents: string[] = [];
  assert(!advanceAutomationQueue(host(invalidStorage, invalidEvents)), "an invalid queue advanced");
  assert(!invalidStorage.has(AutomationQueueStorageKey), "an invalid queue was not removed");
  assert(invalidStorage.get(AutomationQueueErrorStorageKey)?.includes("invalid") === true, "invalid queue error was not recorded");
  assertEquals(invalidEvents.length, 0);

  const emptyStorage = new Map([[AutomationQueueStorageKey, "[]"]]);
  const emptyEvents: string[] = [];
  assert(!advanceAutomationQueue(host(emptyStorage, emptyEvents)), "an empty queue advanced");
  assert(!emptyStorage.has(AutomationQueueStorageKey), "an empty queue key was retained");
  assertEquals(emptyEvents.length, 0);
});

Deno.test("continue and navigation failures clear the queue and pending target", () => {
  const continueStorage = new Map([[AutomationQueueStorageKey, JSON.stringify([first])]]);
  const continueHost = host(continueStorage, []);
  continueHost.preferContinue = () => { throw new Error("continue blocked"); };
  assert(!advanceAutomationQueue(continueHost), "continue failure advanced the queue");
  assert(!continueStorage.has(AutomationQueueStorageKey), "continue failure retained the queue");
  assert(!continueStorage.has(AutomationPendingTargetStorageKey), "continue failure retained the pending target");
  assert(continueStorage.get(AutomationQueueErrorStorageKey)?.includes("continue blocked") === true, "continue failure was not recorded");

  const navigationStorage = new Map([[AutomationQueueStorageKey, JSON.stringify([first])]]);
  const navigationEvents: string[] = [];
  const navigationHost = host(navigationStorage, navigationEvents);
  navigationHost.navigate = () => { throw new Error("native navigation failed"); };
  assert(!advanceAutomationQueue(navigationHost), "navigation failure advanced the queue");
  assertEquals(navigationEvents.join("|"), "prefer-continue|restore-continue");
  assert(!navigationStorage.has(AutomationQueueStorageKey), "navigation failure retained the queue");
  assert(!navigationStorage.has(AutomationPendingTargetStorageKey), "navigation failure retained the pending target");
  assert(navigationStorage.get(AutomationQueueErrorStorageKey)?.includes("native navigation failed") === true, "navigation failure was not recorded");
});

function status(state: AutomationStatus["state"], documentUrl = "https://totale.rosettastone.com/course/course/PATH_101"): AutomationStatus {
  return {
    state,
    documentUrl,
    activityId: "101",
    exerciseIndex: 1,
    exerciseCount: 2,
    stepId: "step-1",
    elapsedMs: 0,
    durationMs: 60_000,
    targetTotalTimeMs: 90_000,
    recordedTimeMs: 0,
    remainingMs: 60_000,
    error: null,
  };
}

Deno.test("completed runs advance once while stop and failure discard queued activities", () => {
  const storage = new Map([[AutomationQueueStorageKey, JSON.stringify([first])]]);
  const callbacks: Array<() => void> = [];
  let advanced = 0;
  const onStatus = createAutomationQueueStatusHandler({
    storage: { removeItem: (key) => { storage.delete(key); } },
    schedule: (callback, delayMs) => {
      assertEquals(delayMs, 0);
      callbacks.push(callback);
      return callbacks.length;
    },
    advance: () => { advanced += 1; return true; },
  });
  onStatus(status("running"));
  onStatus(status("completed"));
  onStatus(status("completed"));
  assertEquals(callbacks.length, 1);
  callbacks[0]();
  assertEquals(advanced, 1);

  storage.set(AutomationQueueStorageKey, JSON.stringify([second]));
  onStatus(status("running", "https://totale.rosettastone.com/course/course/PATH_202"));
  onStatus(status("stopped", "https://totale.rosettastone.com/course/course/PATH_202"));
  assert(!storage.has(AutomationQueueStorageKey), "Stop retained the remaining queue");

  storage.set(AutomationQueueStorageKey, JSON.stringify([second]));
  onStatus(status("failed", "https://totale.rosettastone.com/course/course/PATH_202"));
  assert(!storage.has(AutomationQueueStorageKey), "failure retained the remaining queue");
});
