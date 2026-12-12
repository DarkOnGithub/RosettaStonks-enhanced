import { DOMParser } from "npm:linkedom@0.18.12";
import {
  createAutomationPageAdapter, prepareAutomationPage, preferAutomationContinue, type AutomationPageHost,
} from "./automation_page.ts";
import type { AutomationPageAdapter } from "./activity_automation.ts";

const visibilityKey = "zoom.disablePageVisibility";
const identity = {
  course: "course",
  unit_index: "0",
  lesson_index: "0",
  path_type: "review",
  occurrence: "1",
};
const trackingUrl = "https://tracking.rosettastone.com/";
const initialAggregateTime = 8_000;
const startedAt = 100;
const updatedAt = "2026-12-09T12:00:00.000Z";

type FailureMode =
  | "none"
  | "read-http"
  | "read-xml"
  | "write-http"
  | "write-xml"
  | "write-reject"
  | "readback-mismatch"
  | "aggregate-readback-mismatch";

type DispatchAction = { type: string; payload?: unknown };
type RequestRecord = { url: URL; method: string; body: string };
type StepScore = { correct: number; incorrect: number; skipped: number; challenges: number; complete: boolean };

type TestRoot = {
  app: {
    core: {
      paused: boolean;
      exited: boolean;
      trackingService: { url: string; userId: string; accessKey: string };
    };
    timeout: { timedOut: boolean };
  };
  courseData: {
    productId: string;
    pathId: string;
    loaded: boolean;
    runningPathStartUpChecks: boolean;
    pathStep: number;
    pathData: Record<string, { revision: string; type: string; pathstep: Array<{ id: string }> }>;
    courseData: { course: { unit: { index: string; lesson: { index: string; path: { id: string; type: string }[] }[] }[] } };
    sections: Array<{ steps: string[] }>;
    steps: Record<string, { acts: { act: Array<{ id: string; usage: string; mode: string }> } }>;
    onNextPathLoadSkipResetPathModalAndChooseContinueProgress?: boolean;
  };
  currentPathstep: { rawPathStepData: { id: string } };
  tracking: {
    performance: { actsCorrect: Record<string, number>; actsIncorrect: Record<string, number>; actsSkipped: Record<string, number> };
    pathReset: { autoReset: boolean };
  };
  timer: { timeAtStart: number | null; cummulativeTime: number };
  modal: { currentModalName: string | null };
  error: { fatalError: string | null };
};

function assert(value: unknown, message: string): asserts value {
  if (!value) throw new Error(message);
}

function assertEqual<T>(actual: T, expected: T, message: string): void {
  if (actual !== expected) throw new Error(`${message}; expected ${String(expected)}, received ${String(actual)}`);
}

async function rejects(action: () => unknown, match: RegExp, message: string): Promise<void> {
  try {
    await action();
  } catch (cause) {
    const detail = cause instanceof Error ? `${cause.name}: ${cause.message}` : String(cause);
    assert(match.test(detail), `${message}; unexpected rejection: ${detail}`);
    return;
  }
  throw new Error(`${message}; operation resolved`);
}

async function rejectsPromptly(promise: Promise<unknown>, message: string): Promise<void> {
  const { promise: timedOut, resolve } = Promise.withResolvers<{ kind: "timeout" }>();
  const timeout = setTimeout(() => resolve({ kind: "timeout" }), 100);
  const result = await Promise.race([
    promise.then(
      () => ({ kind: "resolved" as const }),
      (cause: unknown) => ({ kind: "rejected" as const, cause }),
    ),
    timedOut,
  ]);
  clearTimeout(timeout);
  assert(result.kind === "rejected", `${message}; pending operation did not reject promptly`);
  const detail = result.cause instanceof Error ? `${result.cause.name}: ${result.cause.message}` : String(result.cause);
  assert(/abort|stop|cancel/i.test(detail), `${message}; unexpected rejection: ${detail}`);
}

async function settle(): Promise<void> {
  for (let index = 0; index < 24; index += 1) await Promise.resolve();
}

async function waitFor(predicate: () => boolean, message: string): Promise<void> {
  for (let attempt = 0; attempt < 100; attempt += 1) {
    if (predicate()) return;
    await Promise.resolve();
  }
  throw new Error(message);
}


class MemoryStorage implements Storage {
  private readonly values = new Map<string, string>();
  readonly reads: string[] = [];

  get length(): number { return this.values.size; }
  clear(): void { this.values.clear(); }
  getItem(key: string): string | null {
    this.reads.push(key);
    return this.values.get(key) ?? null;
  }
  key(index: number): string | null { return Array.from(this.values.keys())[index] ?? null; }
  removeItem(key: string): void { this.values.delete(key); }
  setItem(key: string, value: string): void { this.values.set(key, String(value)); }
}

interface Fixture {
  adapter: AutomationPageAdapter;
  host: AutomationPageHost;
  state: TestRoot;
  actions: DispatchAction[];
  requests: RequestRecord[];
  storage: MemoryStorage;
  location: { href: string; readonly hostname: string; readonly pathname: string };
  navigator: { onLine: boolean };
  backend: { aggregateTime: number; present: boolean; step: StepScore };
  setNow(value: number): void;
  setFailure(mode: FailureMode): void;
  setReadGate(gate: Promise<void> | null): void;
  setWriteGate(gate: Promise<void> | null): void;
  setAutoStepAdvance(value: boolean): void;
  setSpeechDisabled(value: boolean): void;
  setNativeScoreDrift(value: boolean): void;
  setStep(index: number): void;
  navigateToOtherActivity(): void;
}

function makeFixture({ recordedRow = true }: { recordedRow?: boolean } = {}): Fixture {
  const state: TestRoot = {
    app: {
      core: {
        paused: true,
        exited: false,
        trackingService: { url: trackingUrl, userId: "user-1", accessKey: "access-key" },
      },
      timeout: { timedOut: false },
    },
    courseData: {
      productId: "course",
      pathId: "PATH_1",
      loaded: true,
      runningPathStartUpChecks: false,
      pathStep: 0,
      pathData: { PATH_1: { revision: "1", type: "review", pathstep: [{ id: "step-0" }, { id: "step-1" }] } },
      courseData: {
        course: {
          unit: [{ index: "0", lesson: [{ index: "0", path: [{ id: "PATH_1", type: "review" }] }] }],
        },
      },
      sections: [{ steps: ["step-0", "step-1"] }],
      steps: {
        "step-0": { acts: { act: [{ id: "a", usage: "challenge", mode: "actChoice" }, { id: "a2", usage: "challenge", mode: "actChoice" }] } },
        "step-1": { acts: { act: [{ id: "b", usage: "challenge", mode: "speech" }] } },
      },
      onNextPathLoadSkipResetPathModalAndChooseContinueProgress: false,
    },
    currentPathstep: { rawPathStepData: { id: "step-0" } },
    tracking: {
      performance: { actsCorrect: {}, actsIncorrect: { "step-0": 1 }, actsSkipped: {} },
      pathReset: { autoReset: false },
    },
    timer: { timeAtStart: startedAt, cummulativeTime: 0 },
    modal: { currentModalName: null },
    error: { fatalError: null },
  };
  const backend = {
    aggregateTime: recordedRow ? initialAggregateTime : 0,
    present: recordedRow,
    aggregate: { correct: 0, incorrect: 1, skipped: 0, challenges: 3, complete: false },
    step: { correct: 0, incorrect: 1, skipped: 0, challenges: 2, complete: false },
  };
  const actions: DispatchAction[] = [];
  const requests: RequestRecord[] = [];
  const storage = new MemoryStorage();
  storage.setItem(visibilityKey, "false");
  storage.setItem("unrelated.preference", "preserve-me");
  let now = startedAt;
  let failure: FailureMode = "none";
  let readGate: Promise<void> | null = null;
  let writeGate: Promise<void> | null = null;
  let autoStepAdvance = true;
  let speechDisabled = false;
  let nativeScoreDrift = false;
  let backendStepId = "step-0";
  const listeners = new Set<() => void>();
  const notify = (): void => { for (const listener of Array.from(listeners)) listener(); };

  const location = {
    href: "https://totale.rosettastone.com/course/course/PATH_1",
    get hostname(): string { return new URL(this.href).hostname; },
    get pathname(): string { return new URL(this.href).pathname; },
  };
  const document = new DOMParser().parseFromString("<html><body><div id='player'></div></body></html>", "text/html");
  Object.defineProperty(document, "visibilityState", { configurable: true, value: "hidden" });
  Object.defineProperty(document, "hasFocus", { configurable: true, value: () => false });
  const player = document.querySelector("#player");
  assert(player !== null, "the fake React player element should exist");

  const backendStepXml = (): string => {
    const { correct, incorrect, skipped, challenges, complete } = backend.step;
    return `<path_step_scores><path_step_score><path_step_media_id>${backendStepId}</path_step_media_id><course>${identity.course}</course><unit_index>${identity.unit_index}</unit_index><lesson_index>${identity.lesson_index}</lesson_index><path_type>${identity.path_type}</path_type><occurrence>${identity.occurrence}</occurrence><number_of_challenges>${challenges}</number_of_challenges><score_correct>${correct}</score_correct><score_incorrect>${incorrect}</score_incorrect><score_skipped>${skipped}</score_skipped><complete>${complete}</complete></path_step_score></path_step_scores>`;
  };
  const backendAggregateXml = (): string => !backend.present ? "<path_scores/>" :
    `<path_scores><path_score><course>${identity.course}</course><unit_index>${identity.unit_index}</unit_index><lesson_index>${identity.lesson_index}</lesson_index><path_type>${identity.path_type}</path_type><occurrence>${identity.occurrence}</occurrence><number_of_challenges>${backend.aggregate.challenges}</number_of_challenges><score_correct>${backend.aggregate.correct}</score_correct><score_incorrect>${backend.aggregate.incorrect}</score_incorrect><score_skipped>${backend.aggregate.skipped}</score_skipped><complete>${backend.aggregate.complete}</complete><total_time>${backend.aggregateTime}</total_time></path_score></path_scores>`;

  async function waitForGate(gate: Promise<void> | null, signal: AbortSignal | null | undefined): Promise<void> {
    if (gate === null) return;
    if (signal === undefined || signal === null) {
      await gate;
      return;
    }
    if (signal.aborted) throw new DOMException("The request was aborted.", "AbortError");
    const { promise: aborted, reject } = Promise.withResolvers<never>();
    const onAbort = (): void => reject(new DOMException("The request was aborted.", "AbortError"));
    signal.addEventListener("abort", onAbort, { once: true });
    try {
      await Promise.race([gate, aborted]);
    } finally {
      if (onAbort !== null) signal.removeEventListener("abort", onAbort);
    }
  }

  const host: AutomationPageHost = {
    document,
    location,
    localStorage: storage,
    navigator: { onLine: true },
    performance: { now: () => now },
    DOMParser,
    setTimeout: globalThis.setTimeout,
    clearTimeout: globalThis.clearTimeout,
    async fetch(input, init): Promise<Response> {
      const requestUrl = input instanceof Request ? new URL(input.url) : new URL(String(input));
      const method = (init?.method ?? (input instanceof Request ? input.method : "GET")).toUpperCase();
      const body = typeof init?.body === "string" ? init.body : input instanceof Request ? await input.clone().text() : "";
      requests.push({ url: requestUrl, method, body });
      const signal = init?.signal ?? (input instanceof Request ? input.signal : null);

      if (method === "GET") {
        await waitForGate(readGate, signal);
        if (failure === "read-http") return new Response("tracking unavailable", { status: 503 });
        if (failure === "read-xml") return new Response("<error>tracking rejected the read</error>", { status: 200 });
        const xml = requestUrl.pathname.endsWith("/path_step_scores") ? backendStepXml() : backendAggregateXml();
        return new Response(xml, { status: 200, headers: { "content-type": "text/xml" } });
      }

      assertEqual(method, "POST", "the native tracking fixture should only issue GET and POST requests");
      await waitForGate(writeGate, signal);
      if (failure === "write-reject") throw new Error("fixture write rejected");
      if (failure === "write-http") return new Response("tracking write failed", { status: 503 });
      if (failure === "write-xml") return new Response("<error>tracking write rejected</error>", { status: 200 });

      const parsed = new DOMParser().parseFromString(body, "text/xml");
      const text = (name: string): string => parsed.getElementsByTagName(name)[0]?.textContent?.trim() ?? "";
      if (requestUrl.pathname.endsWith("/path_step_scores")) {
        const intended: StepScore = {
          correct: Number(text("score_correct")),
          incorrect: Number(text("score_incorrect")),
          skipped: Number(text("score_skipped")),
          challenges: Number(text("number_of_challenges")),
          complete: text("complete").toLowerCase() === "true",
        };
        backendStepId = text("path_step_media_id");
        backend.step = failure === "readback-mismatch"
          ? { ...intended, correct: intended.challenges - 1, incorrect: 1, complete: true }
          : intended;
      } else {
        backend.aggregateTime += Number(text("delta_time"));
        backend.present = true;
        const intended = {
          challenges: Number(text("number_of_challenges")),
          correct: Number(text("score_correct")),
          incorrect: Number(text("score_incorrect")),
          skipped: Number(text("score_skipped")),
          complete: false,
        };
        intended.complete = intended.correct + intended.incorrect + intended.skipped >= intended.challenges;
        backend.aggregate = failure === "aggregate-readback-mismatch"
          ? { ...intended, correct: intended.correct + 1 }
          : intended;
      }
      return new Response("<ok/>", { status: 200, headers: { "content-type": "text/xml" } });
    },
  };
  Object.defineProperty(player, "__reactFiber$test", {
    configurable: true,
    value: {
      memoizedProps: {
        path: { id: "PATH_1", course: "foundations", type: "review" },
        store: {
          getState: () => state,
          dispatch(action: DispatchAction): DispatchAction {
            actions.push(action);
            const payload = action.payload as Record<string, unknown> | undefined;
            if (action.type === "SET_NEXT_LOAD_TO_SKIP_RESET_PATH_MODAL_AND_CHOOSE_CONTINUE_PROGRESS") {
              state.courseData.onNextPathLoadSkipResetPathModalAndChooseContinueProgress = payload?.shouldSkip === true;
            } else if (action.type === "UNPAUSE") state.app.core.paused = false;
            else if (action.type === "CANCEL_STEP_RESET") state.modal.currentModalName = null;
            else if (action.type === "RESET_STEP_PERFORMANCE") throw new Error("the fixture must never reset an exercise");
            else if (action.type === "PAUSE") state.app.core.paused = true;
            else if (action.type === "START_TIMER") {
              const currentTime = Math.round(Number(payload?.currentTime ?? now));
              if (state.timer.timeAtStart !== null && state.timer.timeAtStart !== 0) {
                state.timer.cummulativeTime += Math.max(0, currentTime - state.timer.timeAtStart);
              }
              state.timer.timeAtStart = currentTime;
            } else if (action.type === "PAUSE_TIMER") {
              const currentTime = Math.round(Number(payload?.currentTime ?? now));
              if (state.timer.timeAtStart !== null && state.timer.timeAtStart !== 0) {
                state.timer.cummulativeTime += Math.max(0, currentTime - state.timer.timeAtStart);
              }
              state.timer.timeAtStart = null;
            } else if (action.type === "SAVE_PATHSTEP_PROGRESS") {
              const rawData = payload?.rawData as Record<string, unknown>;
              const stepId = String(rawData.path_step_media_id);
              state.tracking.performance.actsCorrect[stepId] = Number(rawData.score_correct);
              state.tracking.performance.actsIncorrect[stepId] = Number(rawData.score_incorrect);
              state.tracking.performance.actsSkipped[stepId] = Number(rawData.score_skipped);
            } else if (action.type === "GO_TO_STEP" && autoStepAdvance) {
              const index = Number(action.payload);
              state.courseData.pathStep = index;
              const step = state.courseData.pathData.PATH_1.pathstep[index];
              state.currentPathstep.rawPathStepData.id = step.id;
            } else if (action.type === "SAVE_PERFORMANCE") {
              const stepId = String(payload?.stepId);
              const acts = state.courseData.steps[stepId].acts.act;
              const stepChallenges = acts.filter((act) => act.usage === "challenge").length;
              const speechChallenges = acts.filter((act) => act.usage === "challenge" && act.mode === "speech").length;
              if (speechDisabled && speechChallenges > 0) {
                state.tracking.performance.actsCorrect[stepId] = stepChallenges - speechChallenges;
                state.tracking.performance.actsIncorrect[stepId] = 0;
                state.tracking.performance.actsSkipped[stepId] = speechChallenges;
              }
              const timerDelta = state.timer.cummulativeTime + Math.max(0, Math.round(now - (state.timer.timeAtStart ?? now)));
              state.timer.cummulativeTime = 0;
              state.timer.timeAtStart = Math.round(now);
              const query = new URLSearchParams({ ...identity, _method: "PUT" });
              const stepQuery = new URLSearchParams(query);
              stepQuery.set("path_step_media_id", stepId);
              const scoreCorrect = Object.values(state.tracking.performance.actsCorrect).reduce((sum, score) => sum + score, 0);
              const scoreIncorrect = Object.values(state.tracking.performance.actsIncorrect).reduce((sum, score) => sum + score, 0);
              const scoreSkipped = Object.values(state.tracking.performance.actsSkipped).reduce((sum, score) => sum + score, 0);
              const stepBody = `<path_step_score><path_step_media_id>${stepId}</path_step_media_id><course>${identity.course}</course><unit_index>${identity.unit_index}</unit_index><lesson_index>${identity.lesson_index}</lesson_index><path_type>${identity.path_type}</path_type><occurrence>${identity.occurrence}</occurrence><number_of_challenges>${stepChallenges}</number_of_challenges><score_correct>${state.tracking.performance.actsCorrect[stepId] ?? 0}</score_correct><score_incorrect>${state.tracking.performance.actsIncorrect[stepId] ?? 0}</score_incorrect><score_skipped>${state.tracking.performance.actsSkipped[stepId] ?? 0}</score_skipped><complete>true</complete><updated_at>${updatedAt}</updated_at></path_step_score>`;
              const aggregateBody = `<path_score><course>${identity.course}</course><unit_index>${identity.unit_index}</unit_index><lesson_index>${identity.lesson_index}</lesson_index><path_type>${identity.path_type}</path_type><occurrence>${identity.occurrence}</occurrence><number_of_challenges>3</number_of_challenges><score_correct>${scoreCorrect}</score_correct><score_incorrect>${scoreIncorrect}</score_incorrect><score_skipped>${scoreSkipped}</score_skipped><delta_time>${timerDelta}</delta_time><updated_at>${updatedAt}</updated_at></path_score>`;
              const stepWrite = host.fetch(`${trackingUrl}users/user-1/path_step_scores?${stepQuery}`, {
                method: "POST",
                headers: { "content-type": "text/xml", "X-ROSETTASTONE-SESSION-TOKEN": "access-key" },
                body: stepBody,
              });
              const aggregateWrite = host.fetch(`${trackingUrl}users/user-1/path_scores?${query}`, {
                method: "POST",
                headers: { "content-type": "text/xml", "X-ROSETTASTONE-SESSION-TOKEN": "access-key" },
                body: aggregateBody,
              });
              void Promise.all([stepWrite, aggregateWrite]).catch(() => undefined);
              if (nativeScoreDrift) state.tracking.performance.actsCorrect[stepId] = (state.tracking.performance.actsCorrect[stepId] ?? 0) + 1;
            }
            notify();
            return action;
          },
          subscribe(listener: () => void): () => void {
            listeners.add(listener);
            return () => listeners.delete(listener);
          },
        },
      },
      return: null,
    },
  });

  return {
    adapter: createAutomationPageAdapter(host),
    host,
    state,
    actions,
    requests,
    storage,
    location,
    navigator: host.navigator as { onLine: boolean },
    backend,
    setNow(value) { now = value; },
    setFailure(mode) { failure = mode; },
    setReadGate(gate) { readGate = gate; },
    setWriteGate(gate) { writeGate = gate; },
    setAutoStepAdvance(value) { autoStepAdvance = value; },
    setSpeechDisabled(value) { speechDisabled = value; },
    setNativeScoreDrift(value) { nativeScoreDrift = value; },
    setStep(index) {
      state.courseData.pathStep = index;
      state.currentPathstep.rawPathStepData.id = state.courseData.pathData.PATH_1.pathstep[index].id;
      notify();
    },
    navigateToOtherActivity() {
      location.href = "https://totale.rosettastone.com/course/course/PATH_2";
      state.courseData.pathId = "PATH_2";
      state.courseData.pathData = { PATH_2: { revision: "1", type: "review", pathstep: [{ id: "other-step" }] } };
      state.courseData.pathStep = 0;
      state.currentPathstep.rawPathStepData.id = "other-step";
    },
  };
}

Deno.test("same-activity return navigates backwards to a bound exercise and waits for the native step", async () => {
  const fixture = makeFixture();
  const exercise = fixture.adapter.readActivity().exercises[0];
  fixture.state.courseData.pathStep = 1;
  fixture.state.currentPathstep.rawPathStepData.id = "step-1";
  fixture.setAutoStepAdvance(false);
  const controller = new AbortController();
  let settled = false;
  const returning = fixture.adapter.returnTo(exercise, controller.signal).then(() => { settled = true; });
  await waitFor(() => matchingActions(fixture.actions, "GO_TO_STEP").length === 1, "return navigation should dispatch its native step");
  assertEqual(fixture.actions.find((action) => action.type === "GO_TO_STEP")?.payload, 0, "return navigation should allow a backward index");
  assert(!settled, "return resolved before the native store selected the expected step");
  fixture.setStep(0);
  await returning;
  assertEqual(fixture.state.currentPathstep.rawPathStepData.id, exercise.stepId, "return should resolve on the requested native step");
  assertEqual(matchingActions(fixture.actions, "SAVE_PATHSTEP_PROGRESS").length, 0, "return navigation must not touch score state");
  assertEqual(fixture.requests.length, 0, "return navigation must not touch tracking state");
  fixture.adapter.restore();
});

Deno.test("return navigation rejects unbound exercises and aborts promptly", async () => {
  const outside = makeFixture();
  const exercise = outside.adapter.readActivity().exercises[0];
  await rejects(
    () => outside.adapter.returnTo({ ...exercise, stepId: "outside-step" }, new AbortController().signal),
    /part of this activity/i,
    "return must reject an exercise outside the activity",
  );
  assertEqual(matchingActions(outside.actions, "GO_TO_STEP").length, 0, "an unbound exercise must not dispatch navigation");
  outside.adapter.restore();

  const pending = makeFixture();
  const selected = pending.adapter.readActivity().exercises[1];
  pending.setAutoStepAdvance(false);
  const controller = new AbortController();
  const returning = pending.adapter.returnTo(selected, controller.signal);
  await waitFor(() => matchingActions(pending.actions, "GO_TO_STEP").length === 1, "return navigation should begin before abort");
  controller.abort();
  await rejectsPromptly(returning, "aborting a pending return should reject promptly");
  pending.adapter.restore();
});

Deno.test("an already-aborted return does not dispatch navigation", async () => {
  const fixture = makeFixture();
  const controller = new AbortController();
  controller.abort();
  await rejectsPromptly(
    fixture.adapter.returnTo(fixture.adapter.readActivity().exercises[1], controller.signal),
    "an already-aborted return should reject promptly",
  );
  assertEqual(matchingActions(fixture.actions, "GO_TO_STEP").length, 0, "an aborted return must not dispatch navigation");
  fixture.adapter.restore();
});

function matchingActions(actions: DispatchAction[], type: string): DispatchAction[] {
  return actions.filter((action) => action.type === type);
}

function assertDescriptorEqual(actual: PropertyDescriptor | undefined, expected: PropertyDescriptor | undefined, message: string): void {
  assert(actual !== undefined && expected !== undefined, `${message}; descriptor is missing`);
  assertEqual(actual.configurable, expected.configurable, `${message}; configurable changed`);
  assertEqual(actual.enumerable, expected.enumerable, `${message}; enumerable changed`);
  assertEqual(actual.writable, expected.writable, `${message}; writable changed`);
  assertEqual(actual.value, expected.value, `${message}; value changed`);
  assertEqual(actual.get, expected.get, `${message}; getter changed`);
  assertEqual(actual.set, expected.set, `${message}; setter changed`);
}

function assertRequestIdentity(request: RequestRecord): void {
  for (const [field, value] of Object.entries(identity)) {
    assertEqual(request.url.searchParams.get(field), value, `${field} should identify the selected activity`);
  }
}

function xmlValue(xml: string, name: string): string {
  const document = new DOMParser().parseFromString(xml, "text/xml");
  return document.getElementsByTagName(name)[0]?.textContent?.trim() ?? "";
}

Deno.test("native startup chooses only the blocked-microphone default prompt and waits through splash", () => {
  for (const micModal of ["browserBlockMicModal", "browserBlockMicModalInApp"]) {
  const fixture = makeFixture();
  const dialog = fixture.host.document.createElement("div");
  dialog.setAttribute("role", "dialog");
  const continueButton = fixture.host.document.createElement("button");
  continueButton.setAttribute("data-qa", "PromptButton");
  continueButton.setAttribute("type", "default");
  continueButton.textContent = "Continuer sans voix";
  const permissionButton = fixture.host.document.createElement("button");
  permissionButton.setAttribute("data-qa", "PromptButton");
  permissionButton.setAttribute("type", "primary");
  permissionButton.textContent = "Autoriser le microphone";
  dialog.append(continueButton, permissionButton);
  fixture.host.document.body.append(dialog);
  fixture.state.modal.currentModalName = micModal;
  let continued = 0;
  let requestedPermission = 0;
  continueButton.addEventListener("click", () => {
    continued += 1;
    fixture.state.modal.currentModalName = "splash";
  });
  permissionButton.addEventListener("click", () => { requestedPermission += 1; });

  assertEqual(prepareAutomationPage(fixture.host), null, "microphone acknowledgement should wait for native loading");
  assertEqual(continued, 1, "the native default acknowledgement should be clicked once");
  assertEqual(requestedPermission, 0, "startup must never request microphone permission");
  assertEqual(prepareAutomationPage(fixture.host), null, "the transient splash should remain unready");
  dialog.remove();
  fixture.state.modal.currentModalName = null;
  fixture.state.app.core.paused = false;
  const activity = prepareAutomationPage(fixture.host);
  assert(activity !== null, "the ready native activity should become available after splash");
  assertEqual(activity.currentStepId, "step-0", "readiness should identify the current graded exercise");
  }
});

Deno.test("native startup blocks unrelated dialogs and ambiguous microphone prompts", async () => {
  const fixture = makeFixture();
  fixture.state.modal.currentModalName = "pathResetModal";
  await rejects(
    () => prepareAutomationPage(fixture.host),
    /Close the Rosetta dialog/u,
    "an unrelated native dialog should stay blocked",
  );
  assertEqual(fixture.actions.length, 0, "an unrelated dialog should not be dismissed");

  fixture.state.modal.currentModalName = "browserBlockMicModal";
  const first = fixture.host.document.createElement("button");
  first.setAttribute("data-qa", "PromptButton");
  first.setAttribute("type", "default");
  const second = fixture.host.document.createElement("button");
  second.setAttribute("data-qa", "PromptButton");
  second.setAttribute("type", "default");
  fixture.host.document.body.append(first, second);
  let clicks = 0;
  first.addEventListener("click", () => { clicks += 1; });
  second.addEventListener("click", () => { clicks += 1; });
  assertEqual(prepareAutomationPage(fixture.host), null, "ambiguous acknowledgement buttons should wait safely");
  assertEqual(clicks, 0, "ambiguous microphone controls must not be clicked");
});

Deno.test("native continue prompt chooses only the no-reset option", async () => {
  const fixture = makeFixture();
  const dialog = fixture.host.document.createElement("div");
  dialog.setAttribute("data-qa", "ResetPathModal");
  const resetButton = fixture.host.document.createElement("button");
  resetButton.setAttribute("data-qa", "PromptButton");
  resetButton.setAttribute("type", "default");
  const continueButton = fixture.host.document.createElement("button");
  continueButton.setAttribute("data-qa", "PromptButton");
  continueButton.setAttribute("type", "primary");
  dialog.append(resetButton, continueButton);
  fixture.host.document.body.append(dialog);
  let resets = 0;
  let continues = 0;
  resetButton.addEventListener("click", () => { resets += 1; });
  continueButton.addEventListener("click", () => { continues += 1; });
  fixture.state.modal.currentModalName = "pathreset";

  await rejects(() => prepareAutomationPage(fixture.host), /no continue option/u, "a reset-only prompt must stay manual");
  assertEqual(resets + continues, 0, "a reset-only prompt must not be clicked");

  Object.assign(fixture.state.tracking.pathReset, { goToFirstStepNoReset: true });
  await rejects(() => prepareAutomationPage(fixture.host), /no continue option/u, "review paths only offer reset choices");
  assertEqual(resets + continues, 0, "a review path prompt must not be clicked");
  fixture.state.courseData.pathData.PATH_1.type = "vocabulary";
  assertEqual(prepareAutomationPage(fixture.host), null, "startup should wait after choosing continue");
  assertEqual(continues, 1, "the native continue option should be chosen once");
  assertEqual(resets, 0, "the reset option must never be chosen");
});

Deno.test("native continue prompt also chooses Rosetta's resume variant", () => {
  const fixture = makeFixture();
  const dialog = fixture.host.document.createElement("div");
  dialog.setAttribute("data-qa", "ResetPathModal");
  const resetButton = fixture.host.document.createElement("button");
  resetButton.setAttribute("data-qa", "PromptButton");
  resetButton.setAttribute("type", "default");
  const continueButton = fixture.host.document.createElement("button");
  continueButton.setAttribute("data-qa", "PromptButton");
  continueButton.setAttribute("type", "primary");
  dialog.append(resetButton, continueButton);
  fixture.host.document.body.append(dialog);
  let resets = 0;
  let continues = 0;
  resetButton.addEventListener("click", () => { resets += 1; });
  continueButton.addEventListener("click", () => { continues += 1; });
  fixture.state.modal.currentModalName = "pathreset";
  fixture.state.courseData.pathData.PATH_1.type = "vocabulary";
  Object.assign(fixture.state.tracking.pathReset, { showJoyReviewBtn: true });
  assertEqual(prepareAutomationPage(fixture.host), null, "startup should wait after choosing continue");
  assertEqual(continues, 1, "the native continue option should be chosen once");
  assertEqual(resets, 0, "the reset option must never be chosen");
});

Deno.test("the native audio check before loading is continued once", () => {
  const fixture = makeFixture();
  const continueButton = fixture.host.document.createElement("button");
  continueButton.setAttribute("data-qa", "PromptButton");
  continueButton.setAttribute("type", "primary");
  fixture.host.document.body.append(continueButton);
  let continues = 0;
  continueButton.addEventListener("click", () => { continues += 1; });
  fixture.state.modal.currentModalName = "startScreen";
  fixture.state.courseData.loaded = false;
  assertEqual(prepareAutomationPage(fixture.host), null, "startup should wait while the activity loads");
  assertEqual(continues, 1, "the audio check should be continued");

  fixture.state.courseData.loaded = true;
  assert(prepareAutomationPage(fixture.host) !== null, "a loaded activity should be ready");
  assertEqual(continues, 1, "the loaded pause overlay must not be clicked");
});

Deno.test("the native start screen can initially unpause but a later manual pause still interrupts", async () => {
  const fixture = makeFixture();
  fixture.state.modal.currentModalName = "startScreen";
  assert(prepareAutomationPage(fixture.host) !== null, "the start-screen pause overlay should permit initial readiness");
  fixture.adapter.keepAlive();
  assertEqual(fixture.state.app.core.paused, false, "automation should perform its initial native unpause");
  fixture.state.app.core.paused = true;
  await rejects(
    () => fixture.adapter.keepAlive(),
    /paused outside automation/u,
    "a subsequent manual pause must not be resumed",
  );
});

Deno.test("continue preference snapshots and restores its one-shot flag and rejects forced resets", async () => {
  const fixture = makeFixture();
  const restore = preferAutomationContinue(fixture.host);
  assertEqual(fixture.state.courseData.onNextPathLoadSkipResetPathModalAndChooseContinueProgress, true, "continue should be armed before opening");
  restore();
  assertEqual(fixture.state.courseData.onNextPathLoadSkipResetPathModalAndChooseContinueProgress, false, "failed opening cleanup should restore the prior flag");
  fixture.state.courseData.onNextPathLoadSkipResetPathModalAndChooseContinueProgress = true;
  restore();
  assertEqual(fixture.state.courseData.onNextPathLoadSkipResetPathModalAndChooseContinueProgress, true, "repeated cleanup must not overwrite a newer continue preference");

  fixture.state.courseData.onNextPathLoadSkipResetPathModalAndChooseContinueProgress = true;
  preferAutomationContinue(fixture.host)();
  assertEqual(fixture.state.courseData.onNextPathLoadSkipResetPathModalAndChooseContinueProgress, true, "cleanup should preserve an already-enabled flag");
  fixture.state.tracking.pathReset.autoReset = true;
  await rejects(
    () => preferAutomationContinue(fixture.host),
    /forcing a path reset/u,
    "continue should refuse the native forced-reset policy",
  );
  assertEqual(fixture.state.courseData.onNextPathLoadSkipResetPathModalAndChooseContinueProgress, true, "forced reset refusal must preserve progress preference");
});

Deno.test("background keepalive unpauses natively and pause or restore reinstates the exact visibility storage method", () => {
  for (const cleanup of ["pause", "restore"] as const) {
    const fixture = makeFixture();
    fixture.adapter.readActivity();
    const storagePrototype = Object.getPrototypeOf(fixture.storage) as object;
    const originalDescriptor = Object.getOwnPropertyDescriptor(storagePrototype, "getItem");

    fixture.adapter.keepAlive();
    assertEqual(fixture.state.app.core.paused, false, "a paused native player should be resumed while automation is active");
    assert(matchingActions(fixture.actions, "UNPAUSE").length === 1, "the native player should receive one resume action");
    assertEqual(fixture.storage.getItem(visibilityKey), "true", "only the visibility preference should be bypassed");
    assertEqual(fixture.storage.getItem("unrelated.preference"), "preserve-me", "unrelated storage values should remain visible");
    assertEqual(fixture.storage.getItem("unrelated.preference"), "preserve-me", "unrelated preferences should not be changed");

    if (cleanup === "pause") fixture.adapter.pause();
    else fixture.adapter.restore();

    assertDescriptorEqual(Object.getOwnPropertyDescriptor(storagePrototype, "getItem"), originalDescriptor, "cleanup should restore the original storage prototype descriptor");
    assertEqual(Object.getOwnPropertyDescriptor(fixture.storage, "getItem"), undefined, "cleanup should not leave an own getItem override");
    assertEqual(fixture.storage.getItem(visibilityKey), "false", "the original visibility preference should be restored");
    assertEqual(fixture.storage.getItem("unrelated.preference"), "preserve-me", "cleanup should preserve unrelated storage values");
  }
});

Deno.test("native score normalization and elapsed saves verify exact tracking writes before advancing one native step", async () => {
  const fixture = makeFixture();
  const activity = fixture.adapter.readActivity();
  assertEqual(activity.currentStepId, "step-0", "automation should bind to the active native exercise");
  fixture.adapter.keepAlive();
  fixture.setNow(1_600);

  const controller = new AbortController();
  const savedTotal = await fixture.adapter.save(activity.exercises[0], controller.signal);
  assertEqual(savedTotal, initialAggregateTime + 1_500, "the engine needs the fresh verified total for its next wait");

  const progressAction = matchingActions(fixture.actions, "SAVE_PATHSTEP_PROGRESS");
  assertEqual(progressAction.length, 1, "partial incorrect progress should be normalized through the native score action");
  assertEqual(fixture.state.tracking.performance.actsCorrect["step-0"], 2, "native progress should mark both challenges correct");
  assertEqual(fixture.state.tracking.performance.actsIncorrect["step-0"], 0, "native progress should clear the prior incorrect score");
  assertEqual(fixture.state.timer.cummulativeTime, 0, "native save should reset the accumulated timer after measuring its delta");
  assertEqual(fixture.backend.aggregateTime, initialAggregateTime + 1_500, "the native elapsed duration should be added to the remote aggregate");
  assertEqual(fixture.backend.step.correct, 2, "remote exercise scores should reflect native progress");
  assertEqual(fixture.backend.step.incorrect, 0, "remote exercise scores should clear the prior incorrect count");
  assertEqual(fixture.backend.step.complete, true, "the remote exercise should be complete");

  const writes = fixture.requests.filter((request) => request.method === "POST");
  assertEqual(writes.length, 2, "a native save should issue one step-score and one aggregate write");
  const stepWrite = writes.find((request) => request.url.pathname.endsWith("/path_step_scores"));
  const aggregateWrite = writes.find((request) => request.url.pathname.endsWith("/path_scores"));
  assert(stepWrite !== undefined && aggregateWrite !== undefined, "both tracking resources should be written");
  assertRequestIdentity(stepWrite);
  assertRequestIdentity(aggregateWrite);
  assertEqual(xmlValue(stepWrite.body, "path_step_media_id"), "step-0", "the step-score write should target the active step");
  assertEqual(xmlValue(stepWrite.body, "number_of_challenges"), "2", "the step-score write should carry the challenge count");
  assertEqual(xmlValue(stepWrite.body, "score_correct"), "2", "the step-score write should carry the normalized correct count");
  assertEqual(xmlValue(stepWrite.body, "score_incorrect"), "0", "the step-score write should carry the normalized incorrect count");
  assertEqual(xmlValue(stepWrite.body, "score_skipped"), "0", "the step-score write should carry the normalized skipped count");
  assertEqual(xmlValue(stepWrite.body, "complete"), "true", "the step-score write should mark exact completion");
  assertEqual(xmlValue(aggregateWrite.body, "delta_time"), "1500", "the aggregate write should use the measured native timer delta");
  assertEqual(xmlValue(stepWrite.body, "updated_at"), updatedAt, "the step-score write should include its update timestamp");
  assertEqual(xmlValue(aggregateWrite.body, "updated_at"), updatedAt, "the aggregate write should share the same update timestamp");

  const reads = fixture.requests.filter((request) => request.method === "GET");
  assertEqual(reads.filter((request) => request.url.pathname.endsWith("/path_step_scores")).length, 1, "the selected step score should be freshly read back after writing");
  assertEqual(reads.filter((request) => request.url.pathname.endsWith("/path_scores")).length, 2, "the aggregate should be read before and after the write");
  assert(reads.every((request) => request.url.searchParams.get("_method") === "GET"), "tracking readbacks should use separate GET resources");

  await fixture.adapter.advance(activity.exercises[1], controller.signal);
  assertEqual(fixture.state.courseData.pathStep, 1, "advancement should select exactly the next native exercise");
  assertEqual(fixture.state.currentPathstep.rawPathStepData.id, "step-1", "native advancement should open the matching step id");
  const advances = matchingActions(fixture.actions, "GO_TO_STEP");
  assertEqual(advances.length, 1, "automation should not advance into another activity");
  assertEqual(advances[0].payload, 1, "native advancement should use the next exercise index");
  fixture.adapter.restore();
});

Deno.test("activity binding marks speech challenge groups", () => {
  const fixture = makeFixture();
  const activity = fixture.adapter.readActivity();
  assertEqual(activity.exercises[0].speech, false, "non-speech challenge groups should not be marked as speech");
  assertEqual(activity.exercises[1].speech, true, "speech challenge groups should be marked as speech");
  fixture.adapter.restore();
});

Deno.test("speech exercises save successfully when native tracking records skipped acts", async () => {
  const fixture = makeFixture();
  fixture.setSpeechDisabled(true);
  fixture.state.tracking.performance.actsCorrect["step-0"] = 2;
  fixture.state.tracking.performance.actsIncorrect["step-0"] = 0;
  fixture.setStep(1);
  const activity = fixture.adapter.readActivity();
  fixture.adapter.keepAlive();
  fixture.setNow(1_600);
  const savedTotal = await fixture.adapter.save(activity.exercises[1], new AbortController().signal);
  assertEqual(savedTotal, initialAggregateTime + 1_500, "the speech save should report its verified activity total");
  assertEqual(fixture.state.tracking.performance.actsSkipped["step-1"], 1, "the native player should record the speech challenge as skipped");
  assertEqual(fixture.backend.step.challenges, 1, "the speech row should retain its challenge count");
  assertEqual(fixture.backend.step.correct + fixture.backend.step.incorrect + fixture.backend.step.skipped, 1, "the server should confirm every speech challenge was recorded");
  assertEqual(fixture.backend.step.complete, true, "the server should mark the speech exercise complete");
  const aggregateWrite = fixture.requests.find((request) => request.method === "POST" && request.url.pathname.endsWith("/path_scores"));
  assert(aggregateWrite !== undefined, "the speech save should write aggregate activity scores");
  assertEqual(xmlValue(aggregateWrite.body, "score_correct"), "2", "the captured aggregate should include prior correct work");
  assertEqual(xmlValue(aggregateWrite.body, "score_skipped"), "1", "the captured aggregate should include the skipped speech act");
  fixture.adapter.restore();
});

Deno.test("aggregate scores are checked against the captured native body", async () => {
  const matching = makeFixture();
  matching.setNativeScoreDrift(true);
  const activity = matching.adapter.readActivity();
  matching.adapter.keepAlive();
  matching.setNow(1_600);
  await matching.adapter.save(activity.exercises[0], new AbortController().signal);
  const aggregateWrite = matching.requests.find((request) => request.method === "POST" && request.url.pathname.endsWith("/path_scores"));
  assert(aggregateWrite !== undefined, "the native save should capture aggregate scores");
  assertEqual(xmlValue(aggregateWrite.body, "score_correct"), "2", "the captured request should contain its correct score");
  assertEqual(matching.state.tracking.performance.actsCorrect["step-0"], 3, "the native in-memory score should differ from the captured body");
  matching.adapter.restore();

  const mismatch = makeFixture();
  mismatch.setFailure("aggregate-readback-mismatch");
  const mismatchActivity = mismatch.adapter.readActivity();
  mismatch.adapter.keepAlive();
  mismatch.setNow(1_600);
  await rejects(
    () => mismatch.adapter.save(mismatchActivity.exercises[0], new AbortController().signal),
    /aggregate scores/i,
    "a server aggregate that differs from the native request should not count as saved",
  );
  mismatch.adapter.restore();
});

Deno.test("Rosetta's own time writes during a save are counted, not treated as a mismatch", async () => {
  const fixture = makeFixture();
  const activity = fixture.adapter.readActivity();
  fixture.adapter.keepAlive();
  fixture.setNow(1_600);
  const saving = fixture.adapter.save(activity.exercises[0], new AbortController().signal);
  // Let the baseline read finish, then Rosetta writes on its own before our save is verified.
  await waitFor(() => fixture.requests.some((request) => request.method === "GET" || request.url.searchParams.get("_method") === "GET"), "baseline read");
  await settle();
  const query = new URLSearchParams({ ...identity, _method: "PUT" });
  const extraBody = `<path_score><number_of_challenges>3</number_of_challenges><score_correct>0</score_correct><score_incorrect>1</score_incorrect><score_skipped>0</score_skipped><delta_time>700</delta_time><updated_at>${updatedAt}</updated_at></path_score>`;
  await fixture.host.fetch(`${trackingUrl}users/user-1/path_scores?${query}`, { method: "POST", body: extraBody });
  const savedTotal = await saving;
  assertEqual(savedTotal, initialAggregateTime + 700 + 1_500, "both real native time writes should be verified");
  fixture.adapter.restore();
});

Deno.test("tracking HTTP errors, XML errors, and rejected writes fail without retrying", async () => {
  const cases: Array<{ mode: FailureMode; message: string }> = [
    { mode: "read-http", message: "HTTP read failure" },
    { mode: "read-xml", message: "XML read failure" },
    { mode: "write-http", message: "HTTP write failure" },
    { mode: "write-xml", message: "XML write failure" },
    { mode: "write-reject", message: "rejected write" },
  ];
  for (const testCase of cases) {
    const fixture = makeFixture();
    fixture.setFailure(testCase.mode);
    const activity = fixture.adapter.readActivity();
    fixture.adapter.keepAlive();
    fixture.setNow(1_600);
    await rejects(
      () => fixture.adapter.save(activity.exercises[0], new AbortController().signal),
      /tracking|http|xml|write|rejected/i,
      testCase.message,
    );
    await settle();
    const posts = fixture.requests.filter((request) => request.method === "POST");
    assert(posts.length <= 2, `${testCase.message} should not retry native tracking writes`);
    if (testCase.mode.startsWith("read-")) assertEqual(posts.length, 0, `${testCase.message} should fail before writing`);
    if (testCase.mode.startsWith("write-")) assert(posts.length > 0, `${testCase.message} should exercise the native write path`);
    assert(matchingActions(fixture.actions, "SAVE_PERFORMANCE").length <= 1, `${testCase.message} should not dispatch a second save`);
    fixture.adapter.restore();
  }
});

Deno.test("remote readback mismatch rejects a save after a single write attempt", async () => {
  const fixture = makeFixture();
  fixture.setFailure("readback-mismatch");
  const activity = fixture.adapter.readActivity();
  fixture.adapter.keepAlive();
  fixture.setNow(1_600);
  await rejects(
    () => fixture.adapter.save(activity.exercises[0], new AbortController().signal),
    /tracking|confirm|complete|score|changed/i,
    "an unconfirmed remote score must not count as saved",
  );
  assertEqual(fixture.backend.step.complete, true, "the mismatched non-voice row should still be marked complete");
  assert(fixture.backend.step.correct < fixture.backend.step.challenges, "the mismatched non-voice row should not be all-correct");
  assertEqual(fixture.requests.filter((request) => request.method === "POST").length, 2, "a readback mismatch should not cause retries");
  assertEqual(matchingActions(fixture.actions, "SAVE_PERFORMANCE").length, 1, "a readback mismatch should not dispatch another native save");
  assertEqual(matchingActions(fixture.actions, "GO_TO_STEP").length, 0, "automation must not advance after an uncertain save");
  fixture.adapter.restore();
});

Deno.test("abort before writing and while reading prevents score and tracking mutations", async () => {
  const beforeWrite = makeFixture();
  const activity = beforeWrite.adapter.readActivity();
  const alreadyAborted = new AbortController();
  alreadyAborted.abort();
  await rejects(
    () => beforeWrite.adapter.save(activity.exercises[0], alreadyAborted.signal),
    /abort|stop|cancel/i,
    "a pre-aborted save should stop before writing",
  );
  assertEqual(beforeWrite.requests.length, 0, "a pre-aborted save should not read or write tracking data");
  assertEqual(matchingActions(beforeWrite.actions, "SAVE_PATHSTEP_PROGRESS").length, 0, "a pre-aborted save should not mutate local scores");

  const duringRead = makeFixture();
  const readGate = Promise.withResolvers<void>();
  duringRead.setReadGate(readGate.promise);
  const readActivity = duringRead.adapter.readActivity();
  duringRead.adapter.keepAlive();
  const controller = new AbortController();
  const pendingRead = duringRead.adapter.save(readActivity.exercises[0], controller.signal);
  await waitFor(() => duringRead.requests.filter((request) => request.method === "GET").length === 1, "the baseline read should start before the read-abort case");
  controller.abort();
  await rejectsPromptly(pendingRead, "aborting tracking reads should reject immediately");
  readGate.resolve();
  await settle();
  assertEqual(duringRead.requests.filter((request) => request.method === "POST").length, 0, "an aborted read must not be followed by tracking writes");
  assertEqual(matchingActions(duringRead.actions, "SAVE_PATHSTEP_PROGRESS").length, 0, "an aborted read must not normalize local scores");
  duringRead.adapter.restore();
});

Deno.test("abort during a pending native save or exercise advance rejects promptly and stops later work", async () => {
  const saving = makeFixture();
  const writeGate = Promise.withResolvers<void>();
  saving.setWriteGate(writeGate.promise);
  const activity = saving.adapter.readActivity();
  saving.adapter.keepAlive();
  const saveController = new AbortController();
  saving.setNow(1_600);
  const pendingSave = saving.adapter.save(activity.exercises[0], saveController.signal);
  await waitFor(() => saving.requests.filter((request) => request.method === "POST").length === 2, "both native tracking writes should be pending before abort");
  saveController.abort();
  await rejectsPromptly(pendingSave, "stopping a pending network save should not wait for the network");
  writeGate.resolve();
  await settle();
  assertEqual(saving.requests.filter((request) => request.method === "GET").length, 1, "an aborted save must not issue remote readback requests");
  assertEqual(matchingActions(saving.actions, "SAVE_PERFORMANCE").length, 1, "an aborted save must not dispatch another native save");
  saving.adapter.restore();

  const advancing = makeFixture();
  const nextActivity = advancing.adapter.readActivity();
  advancing.setAutoStepAdvance(false);
  const advanceController = new AbortController();
  const pendingAdvance = advancing.adapter.advance(nextActivity.exercises[1], advanceController.signal);
  await waitFor(() => matchingActions(advancing.actions, "GO_TO_STEP").length === 1, "the next-step navigation should begin before abort");
  advanceController.abort();
  await rejectsPromptly(pendingAdvance, "stopping a pending advance should reject promptly");
  assertEqual(matchingActions(advancing.actions, "GO_TO_STEP").length, 1, "an aborted advance must not issue another native navigation");
  advancing.adapter.restore();
});

Deno.test("navigation, offline state, and player errors reject and cleanup never pauses a newly navigated activity", async () => {
  const navigated = makeFixture();
  navigated.adapter.readActivity();
  navigated.adapter.keepAlive();
  navigated.navigateToOtherActivity();
  await rejects(
    () => navigated.adapter.keepAlive(),
    /activity|changed|selected|current/i,
    "navigation to another activity should stop the bound adapter",
  );
  navigated.adapter.restore();
  assertEqual(navigated.state.app.core.paused, false, "cleanup must not pause the newly navigated activity");
  assertEqual(matchingActions(navigated.actions, "PAUSE").length, 0, "cleanup must not dispatch PAUSE into the new activity");

  const fixture = makeFixture();
  fixture.adapter.readActivity();
  fixture.adapter.keepAlive();
  fixture.state.error.fatalError = "player failure";
  await rejects(() => fixture.adapter.keepAlive(), /error|failure/i, "a player error should reject further keepalive work");
  fixture.adapter.restore();
  assertEqual(fixture.storage.getItem(visibilityKey), "false", "player-error cleanup should restore normal visibility handling");
});

Deno.test("a brief offline period pauses network work instead of failing the run", async () => {
  const fixture = makeFixture();
  fixture.adapter.readActivity();
  fixture.adapter.keepAlive();
  fixture.navigator.onLine = false;
  fixture.adapter.keepAlive();
  const reading = fixture.adapter.readRecordedTime(new AbortController().signal);
  await settle();
  assertEqual(fixture.requests.length, 0, "no tracking request should be sent while offline");
  fixture.navigator.onLine = true;
  assertEqual(await reading, initialAggregateTime, "the read should complete once the browser is back online");
  fixture.adapter.restore();
});

Deno.test("Rosetta's retry-exercise prompt is closed without resetting, at startup and during a run", () => {
  const startup = makeFixture();
  startup.state.modal.currentModalName = "stepreset";
  assertEqual(prepareAutomationPage(startup.host), null, "startup should wait after closing the prompt");
  assertEqual(matchingActions(startup.actions, "CANCEL_STEP_RESET").length, 1, "the native close action should keep progress");
  assert(prepareAutomationPage(startup.host) !== null, "the activity should be ready after the prompt closes");

  const running = makeFixture();
  running.adapter.readActivity();
  running.adapter.keepAlive();
  running.state.modal.currentModalName = "stepreset";
  running.state.app.core.paused = true;
  running.adapter.keepAlive();
  assertEqual(running.state.app.core.paused, false, "the prompt's own pause should be resumed, not treated as a manual pause");
  assertEqual(matchingActions(running.actions, "RESET_STEP_PERFORMANCE").length, 0, "the exercise must never be reset");
  running.adapter.restore();
});

Deno.test("recorded-time startup reads the exact server total without taking ownership of native timing", async () => {
  const fixture = makeFixture();
  fixture.state.app.core.paused = false;
  assertEqual(await fixture.adapter.readRecordedTime(new AbortController().signal), initialAggregateTime, "did not read canonical server time");
  fixture.adapter.restore();
  assertEqual(fixture.state.app.core.paused, false, "an already-reached or rejected target paused ordinary learning");
  assertEqual(fixture.actions.length, 0, "a read-only baseline changed native learning state");
});

Deno.test("a missing tracking row reads as zero and the first native save verifies from it", async () => {
  const fixture = makeFixture({ recordedRow: false });
  assertEqual(await fixture.adapter.readRecordedTime(new AbortController().signal), 0, "a missing identity should be a verified zero");
  const activity = fixture.adapter.readActivity();
  fixture.adapter.keepAlive();
  fixture.setNow(1_600);
  const savedTotal = await fixture.adapter.save(activity.exercises[0], new AbortController().signal);
  assertEqual(savedTotal, 1_500, "the first save should verify from a zero baseline");
  assertEqual(fixture.backend.present, true, "the native save should create the server row");
  assertEqual(fixture.backend.aggregateTime, 1_500, "the server total should equal the native elapsed time");
  fixture.adapter.restore();
});
