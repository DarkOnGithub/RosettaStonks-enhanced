import { parseHTML } from "npm:linkedom@0.18.12";
import {
  prepareActivityPage,
  type PrepareActivityPageInput,
  type PrepareActivityPageResult,
} from "./activity_page.ts";
import {
  AutomationHookKey, AutomationLeaseStorageKey, AutomationPendingTargetStorageKey,
  AutomationPrepareEvent, ValidationLeaseStorageKey,
} from "../lib/activity_automation.ts";
import { AutomationQueueErrorStorageKey, AutomationQueueStorageKey } from "../lib/automation_queue.ts";

function assert(condition: unknown, message: string): asserts condition {
  if (!condition) throw new Error(message);
}

function assertEquals<T>(actual: T, expected: T): void {
  if (actual !== expected) throw new Error(`Expected ${String(expected)}, got ${String(actual)}`);
}

const course = "SK-ESC-L1-NA-PE-NA-NA-Y-3";
const hookKey = "__rosettastonks_path_score_hook_version__";
const hookVersion = 2;
const enabledKey = "enabled";
const targetKey = "target";
const eventName = "toggle";
const automationLeaseKey = AutomationLeaseStorageKey;
const identity = {
  course,
  unit_index: "1",
  lesson_index: "2",
  path_type: "Listening",
  occurrence: "1",
};

function makeInput(overrides: Partial<PrepareActivityPageInput> = {}): PrepareActivityPageInput {
  return {
    expectedCourseId: course,
    expectedUnitName: "Unit 1 · Foundations",
    expectedLessonName: "Lesson 2",
    expectedIndex: 0,
    expectedTitle: "Listening · 15 minutes",
    expectedActivityId: "78441059",
    expectedIdentity: identity,
    shouldEnablePayload: true,
    timingTarget: {
      lessonKey: "lesson",
      activityId: "78441059",
      identity,
      targetTotalTimeMs: 900_000,
      intentId: "intent",
      expiresAt: Date.now() + 60_000,
    },
    automationTarget: null,
    automationPendingTargetStorageKey: AutomationPendingTargetStorageKey,
    automationQueue: "[]",
    automationQueueStorageKey: AutomationQueueStorageKey,
    automationQueueErrorStorageKey: AutomationQueueErrorStorageKey,
    automationHookKey: AutomationHookKey,
    automationPrepareEvent: AutomationPrepareEvent,
    validationLeaseStorageKey: ValidationLeaseStorageKey,
    enabledStorageKey: enabledKey,
    pendingTargetStorageKey: targetKey,
    automationLeaseStorageKey: automationLeaseKey,
    toggleEventName: eventName,
    hookVersionKey: hookKey,
    hookVersion,
    ...overrides,
  };
}

function makePage(pathId = "PATH_78441059"): {
  document: Document;
  button: HTMLButtonElement;
  clickCount: () => number;
  continueArmed(): boolean;
  preferenceCalls(): number;
  setContinueFlag(value: boolean): void;
  restore: () => void;
  storage: Map<string, string>;
} {
  const { document, window } = parseHTML(`
    <main>
      <div data-qa="course-menu-container">
        <span data-qa="unit_number">Unit 1</span>
        <span data-qa="courseTitle">Foundations</span>
        <button data-qa="lesson-number-2" aria-selected="true">Lesson 2</button>
      </div>
      <article data-qa="path-badge"><span>Listening · 15 minutes</span><button>Start</button></article>
    </main>
  `);
  const card = document.querySelector<HTMLElement>('[data-qa="path-badge"]');
  assert(card !== null, "fixture card should exist");
  const button = card.querySelector<HTMLButtonElement>("button");
  assert(button !== null, "fixture card should have a native Start button");
  let clicks = 0;
  button.addEventListener("click", () => { clicks += 1; });
  // The committed tree holds the selected lesson; the node's own fiber is a stale alternate from the previous one.
  const hostRoot = { child: { memoizedProps: { path: { id: pathId } }, child: { stateNode: card, child: null, sibling: null }, sibling: null } };
  Object.defineProperty(document.querySelector("main"), "__reactContainer$test", {
    configurable: true,
    value: { stateNode: { current: hostRoot } },
  });
  Object.defineProperty(card, "__reactFiber$test", {
    configurable: true,
    value: { memoizedProps: { path: { id: "PATH_STALE" } }, return: null },
  });
  const storage = new Map<string, string>();
  let continueFlag = false;
  let preferenceCallCount = 0;
  const old = {
    document: globalThis.document,
    location: globalThis.location,
    getComputedStyle: globalThis.getComputedStyle,
    htmlButton: globalThis.HTMLButtonElement,
    sessionStorage: globalThis.sessionStorage,
    event: globalThis.Event,
    dispatchEvent: globalThis.dispatchEvent,
    hook: (globalThis as Record<string, unknown>)[hookKey],
    automationHook: (globalThis as Record<string, unknown>)[AutomationHookKey],
  };
  Object.defineProperties(globalThis, {
    document: { configurable: true, value: document },
    location: { configurable: true, value: new URL(`https://totale.rosettastone.com/course/${course}`) },
    getComputedStyle: { configurable: true, value: window.getComputedStyle },
    HTMLButtonElement: { configurable: true, value: window.HTMLButtonElement },
    sessionStorage: {
      configurable: true,
      value: {
        getItem: (key: string) => storage.get(key) ?? null,
        setItem: (key: string, value: string) => { storage.set(key, value); },
        removeItem: (key: string) => { storage.delete(key); },
      },
    },
    Event: { configurable: true, value: window.Event },
    dispatchEvent: { configurable: true, value: (event: Event) => { window.dispatchEvent(event); return true; } },
  });
  (globalThis as Record<string, unknown>)[AutomationHookKey] = {
    activity(): undefined { return undefined; },
    async command(): Promise<null> { return null; },
    preferContinue(): () => void {
      preferenceCallCount += 1;
      const previous = continueFlag;
      continueFlag = true;
      return function restoreContinue(): void { continueFlag = previous; };
    },
  };
  return {
    document,
    button,
    clickCount: () => clicks,
    continueArmed: () => continueFlag,
    preferenceCalls: () => preferenceCallCount,
    setContinueFlag(value) { continueFlag = value; },
    storage,
    restore: () => {
      Object.defineProperties(globalThis, {
        document: { configurable: true, value: old.document },
        location: { configurable: true, value: old.location },
        getComputedStyle: { configurable: true, value: old.getComputedStyle },
        HTMLButtonElement: { configurable: true, value: old.htmlButton },
        sessionStorage: { configurable: true, value: old.sessionStorage },
        Event: { configurable: true, value: old.event },
        dispatchEvent: { configurable: true, value: old.dispatchEvent },
      });
      const host = globalThis as Record<string, unknown>;
      if (old.hook === undefined) delete host[hookKey];
      else host[hookKey] = old.hook;
      if (old.automationHook === undefined) delete host[AutomationHookKey];
      else host[AutomationHookKey] = old.automationHook;
    },
  };
}

function serializedPrepare(): typeof prepareActivityPage {
  return Function(`return (${prepareActivityPage.toString()})`)() as typeof prepareActivityPage;
}

function run(input: PrepareActivityPageInput, hook: number | undefined, pathId?: string, automationActive = false): {
  result: PrepareActivityPageResult;
  storage: Map<string, string>;
  clickCount: () => number;
  continueArmed(): boolean;
  preferenceCalls(): number;
  restore: () => void;
} {
  const page = makePage(pathId);
  if (automationActive) page.storage.set(automationLeaseKey, "true");
  if (hook === undefined) delete (globalThis as Record<string, unknown>)[hookKey];
  else (globalThis as Record<string, unknown>)[hookKey] = hook;
  const result = serializedPrepare()(JSON.stringify(input));
  return {
    result,
    storage: page.storage,
    clickCount: page.clickCount,
    continueArmed: page.continueArmed,
    preferenceCalls: page.preferenceCalls,
    restore: page.restore,
  };
}

Deno.test("serialized preparation arms and opens a matching current hook target once", () => {
  const page = makePage();
  try {
    let toggleDispatched = false;
    let preparationDispatched = false;
    const clickStates: Array<{ toggleDispatched: boolean; preparationDispatched: boolean; targetArmed: boolean; continuePreferred: boolean }> = [];
    const window = page.document.defaultView;
    assert(window !== null, "fixture should expose its page window");
    window.addEventListener(eventName, () => { toggleDispatched = true; });
    window.addEventListener(AutomationPrepareEvent, () => { preparationDispatched = true; });
    page.button.addEventListener("click", () => {
      clickStates.push({
        toggleDispatched,
        preparationDispatched,
        targetArmed: page.storage.has(targetKey),
        continuePreferred: page.continueArmed(),
      });
    });
    (globalThis as Record<string, unknown>)[hookKey] = hookVersion;
    assertEquals(serializedPrepare()(JSON.stringify(makeInput())), "prepared");
    assertEquals(page.storage.get(enabledKey), "true");
    assert(page.storage.has(targetKey), "prepared target should be stored");
    assertEquals(page.clickCount(), 1);
    const clickState = clickStates[0];
    assert(clickState !== undefined, "native Start button was not clicked");
    assertEquals(clickState.toggleDispatched, true);
    assertEquals(clickState.preparationDispatched, true);
    assertEquals(clickState.targetArmed, true);
    assertEquals(clickState.continuePreferred, true);
    assertEquals(page.preferenceCalls(), 1);
  } finally {
    page.restore();
  }
});

Deno.test("missing or stale hooks reject without mutating page storage or clicking", () => {
  for (const hook of [undefined, hookVersion - 1]) {
    const runResult = run(makeInput(), hook);
    try {
      assertEquals(runResult.result, "hook-unavailable");
      assertEquals(runResult.storage.size, 0);
      assertEquals(runResult.clickCount(), 0);
    } finally {
      runResult.restore();
    }
  }
});

Deno.test("same-title card with a different canonical path is stale and never opened", () => {
  const runResult = run(makeInput(), hookVersion, "PATH_WRONG");
  try {
    assertEquals(runResult.result, "stale");
    assertEquals(runResult.storage.size, 0);
    assertEquals(runResult.clickCount(), 0);
  } finally {
    runResult.restore();
  }
});

Deno.test("non-curriculum and unavailable cards never open", () => {
  for (const scenario of ["not-curriculum", "disabled", "missing-button"] as const) {
    const page = makePage();
    try {
      if (scenario === "not-curriculum") {
        Object.defineProperty(globalThis, "location", {
          configurable: true,
          value: new URL("https://example.com/course/other"),
        });
      } else if (scenario === "disabled") {
        page.button.disabled = true;
      } else {
        page.button.remove();
      }
      const expected = scenario === "not-curriculum" ? "not-curriculum" : "unavailable";
      assertEquals(serializedPrepare()(JSON.stringify(makeInput())), expected);
      assertEquals(page.clickCount(), 0);
    } finally {
      page.restore();
    }
  }
});

Deno.test("normal preparation without timing mode still opens the native card once", () => {
  const runResult = run(makeInput({ shouldEnablePayload: false, timingTarget: null }), undefined);
  try {
    assertEquals(runResult.result, "prepared");
    assertEquals(runResult.storage.get(enabledKey), "false");
    assertEquals(runResult.storage.has(targetKey), false);
    assertEquals(runResult.clickCount(), 1);
    assertEquals(runResult.continueArmed(), true);
    assertEquals(runResult.preferenceCalls(), 1);
  } finally {
    runResult.restore();
  }
});
Deno.test("preparation cannot mutate or open an activity while automation holds the page lease", () => {
  const runResult = run(makeInput(), hookVersion, undefined, true);
  try {
    assertEquals(runResult.result, "automation-running");
    assertEquals(runResult.storage.size, 1);
    assertEquals(runResult.storage.get(automationLeaseKey), "true");
    assertEquals(runResult.clickCount(), 0);
  } finally {
    runResult.restore();
  }
});

function automationInput(): PrepareActivityPageInput {
  return makeInput({
    shouldEnablePayload: false, timingTarget: null,
    automationTarget: {
      activityId: "78441059", identity: { ...identity }, targetTotalTimeMs: 30 * 60_000,
      intentId: "auto-intent", expiresAt: Date.now() + 60_000,
    },
    automationQueue: JSON.stringify([{
      activityId: "123",
      title: "Queued activity",
      identity: { ...identity, course: "course-2" },
      targetTotalTimeMs: 20 * 60_000,
    }]),
  });
}

Deno.test("automation and top-up preparations arm their targets before opening the card once", () => {
  const page = makePage();
  try {
    const clickTargets: Array<{ automation: boolean; timing: boolean; continuePreferred: boolean }> = [];
    page.button.addEventListener("click", () => {
      clickTargets.push({
        automation: page.storage.has(AutomationPendingTargetStorageKey),
        timing: page.storage.has(targetKey),
        continuePreferred: page.continueArmed(),
      });
    });
    (globalThis as Record<string, unknown>)[hookKey] = hookVersion;
    page.storage.set(AutomationQueueErrorStorageKey, "old queue error");
    page.storage.set(targetKey, "old-top-up");
    const input = automationInput();
    assertEquals(serializedPrepare()(JSON.stringify(input)), "prepared");
    assertEquals(page.storage.get(enabledKey), "false");
    assert(!page.storage.has(targetKey), "left top-up armed alongside automation");
    const prepared = JSON.parse(page.storage.get(AutomationPendingTargetStorageKey)!);
    assertEquals(prepared.targetTotalTimeMs, 30 * 60_000);
    const storedQueue = JSON.parse(page.storage.get(AutomationQueueStorageKey) ?? "null");
    assertEquals(storedQueue[0].title, "Queued activity");
    assert(!page.storage.has(AutomationQueueErrorStorageKey), "new automation preparation kept an old queue error");
    assertEquals(prepared.identity.lesson_index, identity.lesson_index);
    assertEquals(page.clickCount(), 1);
    const automationClick = clickTargets[0];
    assert(automationClick !== undefined, "automation click state was not recorded");
    assertEquals(automationClick.automation, true);
    assertEquals(automationClick.timing, false);
    assertEquals(automationClick.continuePreferred, true);
    assertEquals(serializedPrepare()(JSON.stringify(makeInput())), "prepared");
    assert(!page.storage.has(AutomationPendingTargetStorageKey), "top-up preparation left old automation armed");
    assert(!page.storage.has(AutomationQueueStorageKey), "top-up preparation left an automation queue");
    assert(!page.storage.has(AutomationQueueErrorStorageKey), "top-up preparation left a queue error");
    assertEquals(page.storage.get(enabledKey), "true");
    assertEquals(page.clickCount(), 2);
    const timingClick = clickTargets[1];
    assert(timingClick !== undefined, "top-up click state was not recorded");
    assertEquals(timingClick.automation, false);
    assertEquals(timingClick.timing, true);
    assertEquals(timingClick.continuePreferred, true);
    assertEquals(page.preferenceCalls(), 2);
    assertEquals(serializedPrepare()(JSON.stringify(makeInput({ shouldEnablePayload: false, timingTarget: null }))), "prepared");
    assert(!page.storage.has(AutomationQueueStorageKey), "normal preparation left an automation queue");
    assert(!page.storage.has(AutomationQueueErrorStorageKey), "normal preparation left a queue error");
    assertEquals(page.clickCount(), 3);
    assertEquals(page.preferenceCalls(), 3);
  } finally { page.restore(); }
});

Deno.test("automation preparation rejects conflicting or invalid state without mutating or opening", () => {
  for (const scenario of ["legacy-hook", "missing-continue", "wrong-identity", "both-modes", "validation", "missing-identity", "wrong-target", "missing-target", "queue-without-automation"] as const) {
    const page = makePage();
    try {
      const input = automationInput();
      const api = scenario === "legacy-hook"
        ? { command: () => undefined }
        : scenario === "missing-continue"
        ? { activity: () => undefined, command: () => undefined }
        : {
          activity: () => undefined,
          command: () => undefined,
          preferContinue(): () => void { return () => undefined; },
        };
      (globalThis as Record<string, unknown>)[AutomationHookKey] = api;
      let expected: PrepareActivityPageResult = "hook-unavailable";
      if (scenario === "wrong-identity") { input.automationTarget!.identity.lesson_index = "99"; expected = "stale"; }
      if (scenario === "both-modes") { input.shouldEnablePayload = true; input.timingTarget = makeInput().timingTarget; expected = "mode-conflict"; }
      if (scenario === "validation") { page.storage.set(ValidationLeaseStorageKey, "owned"); expected = "validation-running"; }
      if (scenario === "missing-identity") { input.expectedIdentity = null; expected = "target-unavailable"; }
      if (scenario === "wrong-target") { input.automationTarget!.activityId = "99"; expected = "target-unavailable"; }
      if (scenario === "missing-target") {
        input.automationTarget = null;
        input.automationQueue = "[]";
        input.shouldEnablePayload = true;
        expected = "target-unavailable";
      }
      if (scenario === "queue-without-automation") {
        input.automationTarget = null;
        input.shouldEnablePayload = false;
        input.timingTarget = null;
        expected = "mode-conflict";
      }
      assertEquals(serializedPrepare()(JSON.stringify(input)), expected);
      assert(!page.storage.has(AutomationPendingTargetStorageKey) && !page.storage.has(targetKey) && !page.storage.has(enabledKey), "rejected preparation changed timing state");
      assertEquals(page.clickCount(), 0);
    } finally { page.restore(); }
  }
});

Deno.test("preparation reports storage write failure without leaving automation armed or clicking", () => {
  const page = makePage();
  try {
    const storage = globalThis.sessionStorage;
    Object.defineProperty(globalThis, "sessionStorage", {
      configurable: true,
      value: {
        getItem: storage.getItem,
        setItem: () => { throw new DOMException("Storage access denied", "SecurityError"); },
        removeItem: storage.removeItem,
      },
    });
    const result = serializedPrepare()(JSON.stringify(automationInput()));
    assert(typeof result === "object", "the storage failure was hidden behind an unrelated preparation result");
    assert(result.error.includes("Storage access denied"), "the actual browser failure was discarded");
    assert(!page.storage.has(AutomationPendingTargetStorageKey), "failed preparation stayed armed");
    assert(!page.storage.has(AutomationQueueStorageKey), "failed preparation left its queue armed");
    assertEquals(page.clickCount(), 0);
  } finally { page.restore(); }
});

Deno.test("preparation event failure does not open the card or leave automation armed", () => {
  const page = makePage();
  try {
    const dispatch = globalThis.dispatchEvent;
    Object.defineProperty(globalThis, "dispatchEvent", {
      configurable: true,
      value: (event: Event) => {
        if (event.type === AutomationPrepareEvent) throw new Error("event dispatch failed");
        return dispatch.call(globalThis, event);
      },
    });
    const result = serializedPrepare()(JSON.stringify(automationInput()));
    assert(typeof result === "object", "the failed preparation event was ignored");
    assert(result.error.includes("event dispatch failed"), "the event failure was discarded");
    assert(!page.storage.has(AutomationPendingTargetStorageKey), "failed preparation stayed armed");
    assert(!page.storage.has(AutomationQueueStorageKey), "failed preparation left its queue armed");
    assertEquals(page.clickCount(), 0);
    assertEquals(page.preferenceCalls(), 0);
  } finally { page.restore(); }
});


Deno.test("a native forced path reset blocks the prepared click and clears automation target", () => {
  const page = makePage();
  try {
    (globalThis as Record<string, unknown>)[AutomationHookKey] = {
      activity: () => undefined,
      command: () => undefined,
      preferContinue(): () => void {
        throw new Error("Rosetta is forcing a path reset; continuing would erase existing progress.");
      },
    };
    const result = serializedPrepare()(JSON.stringify(automationInput()));
    assert(typeof result === "object", "the native forced reset was not reported");
    assert(result.error.includes("forcing a path reset"), "the native reset policy explanation was lost");
    assert(!page.storage.has(AutomationPendingTargetStorageKey), "forced reset refusal left automation armed");
    assert(!page.storage.has(AutomationQueueStorageKey), "failed preparation left its queue armed");
    assertEquals(page.clickCount(), 0);
  } finally { page.restore(); }
});
Deno.test("failed native click restores the prior continue preference and clears automation target", () => {
  const page = makePage();
  try {
    page.setContinueFlag(true);
    let attempts = 0;
    Object.defineProperty(page.button, "click", {
      configurable: true,
      value: () => {
        attempts += 1;
        throw new Error("native click failed");
      },
    });
    const result = serializedPrepare()(JSON.stringify(automationInput()));
    assert(typeof result === "object", "the failed native click was ignored");
    assert(result.error.includes("native click failed"), "the click failure was discarded");
    assertEquals(attempts, 1);
    assertEquals(page.clickCount(), 0);
    assertEquals(page.preferenceCalls(), 1);
    assertEquals(page.continueArmed(), true);
    assert(!page.storage.has(AutomationPendingTargetStorageKey), "failed click left automation armed");
    assert(!page.storage.has(AutomationQueueStorageKey), "failed preparation left its queue armed");
  } finally { page.restore(); }
});
