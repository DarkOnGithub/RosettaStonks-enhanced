/// <reference lib="dom" />
import type { AutomationActivity, AutomationExercise, AutomationPageAdapter } from "./activity_automation.ts";
import type { PathScoreActivityIdentity } from "./path_score_verification.ts";

const VisibilityKey = "zoom.disablePageVisibility";
const IdentityFields = ["course", "unit_index", "lesson_index", "path_type", "occurrence"] as const;
const RequestTimeoutMs = 15_000;
const OfflineWaitMs = 10 * 60_000;

interface NativeAction { type: string; payload?: unknown }
interface NativeStore {
  getState(): NativeState;
  dispatch(action: NativeAction): unknown;
  subscribe(listener: () => void): () => void;
}
interface NativePath { id?: string; type: string; revision: string; pathstep: { id: string }[] }
interface NativeState {
  app: {
    core: { paused: boolean; exited: boolean; trackingService: { url: string; userId: string; accessKey: string } };
    timeout: { timedOut: boolean };
  };
  courseData: {
    productId: string; pathId: string; loaded: boolean; runningPathStartUpChecks: boolean; pathStep: number;
    pathData: Record<string, NativePath>;
    courseData: Record<string, { unit: { index: string | number; lesson: { index: string | number; path: { id: string; type: string }[] }[] }[] }>;
    sections: { steps: string[] }[];
    steps: Record<string, { acts: { act: { id: string; usage: string; mode: string }[] } }>;
    onNextPathLoadSkipResetPathModalAndChooseContinueProgress?: boolean;
  };
  currentPathstep: { rawPathStepData: { id: string } };
  tracking: {
    performance: { actsCorrect: Record<string, number>; actsIncorrect: Record<string, number>; actsSkipped: Record<string, number> };
    pathReset?: { autoReset: boolean; goToFirstStepNoReset?: boolean; showJoyReviewBtn?: boolean };
  };
  timer: { timeAtStart: number | null; cummulativeTime: number };
  modal?: { currentModalName?: string | null };
  error: { fatalError: unknown };
}

export interface AutomationPageHost {
  document: Document;
  location: { href: string };
  localStorage: Storage;
  navigator: { onLine: boolean };
  performance: { now(): number };
  fetch(input: RequestInfo | URL, init?: RequestInit): Promise<Response>;
  DOMParser: new () => DOMParser;
  setTimeout(callback: () => void, delay: number): number;
  clearTimeout(handle: number): void;
}

interface CapturedSave {
  delta: number;
  scores: { score_correct: number; score_incorrect: number; score_skipped: number };
}

interface ActivityTimeWrites {
  delta: number;
  writes: number;
  latestScores: CapturedSave["scores"] | null;
}

interface Binding {
  store: NativeStore;
  activity: Omit<AutomationActivity, "currentStepId">;
  path: NativePath;
  steps: NativeState["courseData"]["steps"];
}

function findStore(document: Document): NativeStore | null {
  type Fiber = { memoizedProps?: { store?: NativeStore }; stateNode?: { store?: NativeStore }; return?: Fiber };
  const visited = new Set<Fiber>();
  for (const element of document.querySelectorAll("div")) {
    const key = Object.getOwnPropertyNames(element).find((key) => key.startsWith("__reactFiber$") || key.startsWith("__reactInternalInstance$"));
    let fiber = key === undefined ? undefined : (element as unknown as Record<string, Fiber>)[key];
    while (fiber !== undefined && fiber !== null && !visited.has(fiber)) {
      visited.add(fiber);
      const store = fiber.memoizedProps?.store ?? fiber.stateNode?.store;
      if (typeof store?.getState === "function" && typeof store.dispatch === "function" && typeof store.subscribe === "function") return store;
      fiber = fiber.return;
    }
  }
  return null;
}

/** Navigates within the native player so its store and one-shot continue flag survive. */
export function navigateNative(path: string, document: Document = globalThis.document): void {
  const store = findStore(document);
  if (store === null) throw new Error("The Rosetta player store is unavailable. Finish loading the activity first.");
  store.dispatch({
    type: "@@router/CALL_HISTORY_METHOD",
    payload: { method: "push", args: [path] },
  });
}

function assertOperational(host: AutomationPageHost, state: NativeState): void {
  if (state.error?.fatalError || state.app?.core?.exited || state.app?.timeout?.timedOut) {
    throw new Error("Rosetta reported an error, exited, or timed out.");
  }
}

function healthy(host: AutomationPageHost, state: NativeState): void {
  assertOperational(host, state);
  const modalName = state.modal?.currentModalName;
  // startScreen/pauseScreen are Rosetta's pause overlays; keepAlive's canResume guard decides who paused.
  if ((modalName && modalName !== "startScreen" && modalName !== "pauseScreen") ||
    host.document.querySelector('[role="dialog"]:not([aria-hidden="true"]), [aria-modal="true"]')) {
    throw new Error("Close the Rosetta dialog before continuing.");
  }
}

/**
 * Revisiting a finished exercise shows Rosetta's "retry this exercise?" prompt, which pauses the player.
 * Its only button resets the exercise; the native close action (CANCEL_STEP_RESET) keeps the scores.
 */
function dismissStepReset(store: NativeStore): boolean {
  if (store.getState().modal?.currentModalName !== "stepreset") return false;
  store.dispatch({ type: "CANCEL_STEP_RESET" });
  return true;
}


function bind(host: AutomationPageHost): Binding {
  const url = new URL(host.location.href);
  const pathId = /\/PATH_(\d+)(?:\/)?$/u.exec(url.pathname);
  if (url.protocol !== "https:" || url.hostname !== "totale.rosettastone.com" || pathId === null) {
    throw new Error("Open a Rosetta Foundations activity before starting automation.");
  }
  const store = findStore(host.document);
  if (store === null) throw new Error("The Rosetta player store is unavailable. Finish loading the activity first.");
  const state = store.getState();
  healthy(host, state);
  const cd = state.courseData;
  if (!cd?.loaded || cd.runningPathStartUpChecks || cd.pathId !== `PATH_${pathId[1]}`) throw new Error("The activity has not finished loading.");
  const path = cd.pathData[cd.pathId];
  if (!Array.isArray(path?.pathstep) || !Array.isArray(cd.sections)) throw new Error("The native exercise list is unavailable.");
  const identities: PathScoreActivityIdentity[] = [];
  for (const unit of cd.courseData[cd.productId]?.unit ?? []) {
    for (const lesson of unit.lesson) {
      for (const candidate of lesson.path) {
        if (candidate.id === cd.pathId && candidate.type === path.type) {
          identities.push({ course: cd.productId, unit_index: String(unit.index), lesson_index: String(lesson.index), path_type: candidate.type, occurrence: "1" });
        }
      }
    }
  }
  if (identities.length !== 1) throw new Error("The activity's canonical identity is ambiguous or missing.");
  const sectionSteps = new Set(cd.sections.flatMap((section) => section.steps));
  const exercises: AutomationExercise[] = [];
  const seen = new Set<string>();
  for (const [index, step] of path.pathstep.entries()) {
    if (seen.has(step.id)) throw new Error("The native exercise list contains duplicate identifiers.");
    seen.add(step.id);
    if (!sectionSteps.has(step.id)) continue;
    const acts = cd.steps[step.id]?.acts?.act;
    if (!Array.isArray(acts)) throw new Error("The exercise's question count is unavailable.");
    const challenges = acts.filter((act) => act.usage === "challenge").length;
    const speech = acts.some((act) => act.usage === "challenge" && act.mode === "speech");
    if (challenges > 0) exercises.push({ stepId: step.id, index, challenges, speech });
  }
  if (!exercises.length) throw new Error("This activity has no graded exercise groups.");
  return { store, path, steps: cd.steps, activity: { documentUrl: host.location.href, activityId: pathId[1], identity: identities[0], exercises } };
}

export function prepareAutomationPage(
  host: AutomationPageHost = globalThis as unknown as AutomationPageHost,
): AutomationActivity | null {
  const url = new URL(host.location.href);
  const pathId = /\/PATH_(\d+)(?:\/)?$/u.exec(url.pathname);
  if (url.protocol !== "https:" || url.hostname !== "totale.rosettastone.com" || pathId === null) {
    throw new Error("Open a Rosetta Foundations activity before starting automation.");
  }
  const store = findStore(host.document);
  if (store === null) return null;
  const state = store.getState();
  assertOperational(host, state);
  const modalName = state.modal?.currentModalName;
  if (modalName === "splash") return null;
  if (dismissStepReset(store)) return null;
  if (modalName === "browserBlockMicModal" || modalName === "browserBlockMicModalInApp") {
    const prompts = Array.from(host.document.querySelectorAll<HTMLButtonElement>('button[data-qa="PromptButton"][type="default"]'))
      .filter((button) => !button.disabled && button.getAttribute("aria-disabled") !== "true");
    if (prompts.length !== 1) return null;
    const prompt = prompts[0];
    const dialogs = host.document.querySelectorAll('[role="dialog"]:not([aria-hidden="true"]), [aria-modal="true"]');
    const dialog = dialogs.item(0);
    if (dialogs.length > 0 && (dialogs.length !== 1 || dialog === null || !dialog.contains(prompt))) {
      throw new Error("Close the Rosetta dialog before continuing.");
    }
    prompt.click();
    return null;
  }
  if (modalName === "pathreset") {
    // Rosetta's "continue my progress" option is offered as either go-to-first-step-without-reset or
    // resume-review; milestone/review paths offer reset-only choices, so they stay manual.
    const pathReset = state.tracking?.pathReset;
    const pathType = state.courseData?.pathData?.[state.courseData.pathId]?.type ?? "";
    if ((pathReset?.goToFirstStepNoReset !== true && pathReset?.showJoyReviewBtn !== true) || /review|milestone/iu.test(pathType)) {
      throw new Error("Rosetta asks to restart this activity and offers no continue option.");
    }
    const dialog = host.document.querySelector('[data-qa="ResetPathModal"]');
    const prompts = dialog === null ? [] : Array.from(dialog.querySelectorAll<HTMLButtonElement>('button[data-qa="PromptButton"][type="primary"]'))
      .filter((button) => !button.disabled && button.getAttribute("aria-disabled") !== "true");
    if (prompts.length !== 1) return null;
    prompts[0].click();
    return null;
  }
  healthy(host, state);
  const courseData = state.courseData;
  if (!courseData?.loaded || courseData.runningPathStartUpChecks) {
    // Before loading, the native start screen is the "check your audio" page with a single Continue button.
    if (modalName === "startScreen") {
      const prompts = Array.from(host.document.querySelectorAll<HTMLButtonElement>('button[data-qa="PromptButton"]'))
        .filter((button) => !button.disabled && button.getAttribute("aria-disabled") !== "true");
      if (prompts.length === 1) prompts[0].click();
    }
    return null;
  }
  if (courseData.pathId !== `PATH_${pathId[1]}`) return null;
  const path = courseData.pathData[courseData.pathId];
  if (!Array.isArray(path?.pathstep) || !Array.isArray(courseData.sections)) return null;
  try {
    return createAutomationPageAdapter(host).readActivity();
  } catch (cause) {
    if (cause instanceof Error && cause.message === "The current graded exercise is not ready.") return null;
    throw cause;
  }
}

export function preferAutomationContinue(
  host: AutomationPageHost = globalThis as unknown as AutomationPageHost,
): () => void {
  const store = findStore(host.document);
  if (store === null) throw new Error("The Rosetta player store is unavailable. Finish loading the activity first.");
  const state = store.getState();
  // Only arms a native one-shot flag; readiness checks still block unrelated dialogs before any run starts.
  if (state.tracking?.pathReset?.autoReset === true) {
    throw new Error("Rosetta is forcing a path reset; continuing would erase existing progress.");
  }
  const previous = state.courseData.onNextPathLoadSkipResetPathModalAndChooseContinueProgress === true;
  store.dispatch({
    type: "SET_NEXT_LOAD_TO_SKIP_RESET_PATH_MODAL_AND_CHOOSE_CONTINUE_PROGRESS",
    payload: { shouldSkip: true },
  });
  let restored = false;
  return (): void => {
    if (restored) return;
    restored = true;
    store.dispatch({
      type: "SET_NEXT_LOAD_TO_SKIP_RESET_PATH_MODAL_AND_CHOOSE_CONTINUE_PROGRESS",
      payload: { shouldSkip: previous },
    });
  };
}

function xmlText(element: Element, field: string): string | null {
  const child = Array.from(element.children).find((child) => (child.localName ?? child.tagName) === field);
  return child?.textContent?.trim() ?? null;
}

function integer(element: Element, field: string): number {
  const text = xmlText(element, field);
  const value = Number(text);
  if (text === null || !/^\d+$/u.test(text) || !Number.isSafeInteger(value)) throw new Error(`Tracking returned invalid ${field}.`);
  return value;
}

function parseXml(host: AutomationPageHost, body: string): Element {
  const document = new host.DOMParser().parseFromString(body, "text/xml");
  const root = document.documentElement;
  if (!root || document.querySelector("parsererror, error, errors, failure")) throw new Error("Rosetta returned invalid XML or an XML error.");
  return root;
}

function matchesIdentity(element: Element, identity: PathScoreActivityIdentity, required: boolean): boolean {
  return IdentityFields.every((field) => {
    const actual = xmlText(element, field);
    return (!required && actual === null) || actual === identity[field];
  });
}

function findRow(root: Element, tag: string, match: (row: Element) => boolean): Element | null {
  const matches = Array.from(root.getElementsByTagName(tag)).filter(match);
  if (matches.length > 1) throw new Error(`Tracking returned multiple matching ${tag} records.`);
  return matches.length === 0 ? null : matches[0];
}

function selectRow(root: Element, tag: string, match: (row: Element) => boolean): Element {
  const row = findRow(root, tag, match);
  if (row === null) throw new Error(`Tracking returned no unique matching ${tag} record.`);
  return row;
}

function assertCompleted(row: Element, challenges: number): void {
  if (xmlText(row, "complete") !== "true" || integer(row, "number_of_challenges") !== challenges ||
    integer(row, "score_correct") !== challenges || integer(row, "score_incorrect") !== 0 || integer(row, "score_skipped") !== 0) {
    throw new Error("Tracking did not confirm the requested exercise completion.");
  }
}

function assertVoiceCompleted(row: Element, challenges: number): void {
  const completed = integer(row, "score_correct") + integer(row, "score_incorrect") + integer(row, "score_skipped");
  if (xmlText(row, "complete") !== "true" || integer(row, "number_of_challenges") !== challenges || completed !== challenges) {
    throw new Error("Tracking did not confirm the requested exercise completion.");
  }
}

export function createAutomationPageAdapter(
  host: AutomationPageHost = globalThis as unknown as AutomationPageHost,
): AutomationPageAdapter {
  let binding: Binding | null = null;
  let restored = false;
  let visibility: { owner: object; descriptor: PropertyDescriptor; wrapped: (this: Storage, key: string) => string | null } | null = null;
  let canResume = true;
  let ownsTiming = false;

  function state(): NativeState {
    if (restored) throw new Error("This automation run has ended.");
    binding ??= bind(host);
    if (host.location.href !== binding.activity.documentUrl) throw new Error("The activity page changed.");
    // The prompt pauses the player itself; resuming afterwards is ours, not a manual pause.
    if (dismissStepReset(binding.store)) canResume = true;
    const current = binding.store.getState();
    healthy(host, current);
    const cd = current.courseData;
    if (cd.productId !== binding.activity.identity.course || cd.pathId !== `PATH_${binding.activity.activityId}` ||
      cd.pathData[cd.pathId] !== binding.path || cd.steps !== binding.steps) throw new Error("The native activity data changed.");
    return current;
  }

  function dispatch(type: string, payload?: unknown): void {
    binding!.store.dispatch({ type, ...(payload === undefined ? {} : { payload }) });
  }

  function bypassVisibility(): void {
    if (visibility !== null || host.localStorage.getItem(VisibilityKey) === "true") return;
    let owner: object | null = host.localStorage;
    let descriptor: PropertyDescriptor | undefined;
    while (owner !== null) {
      descriptor = Object.getOwnPropertyDescriptor(owner, "getItem");
      if (descriptor !== undefined) break;
      owner = Object.getPrototypeOf(owner);
    }
    if (owner === null || typeof descriptor?.value !== "function" || !descriptor.configurable) throw new Error("The page's visibility setting cannot be scoped safely.");
    const original = descriptor.value as Storage["getItem"];
    const wrapped = function (this: Storage, key: string): string | null {
      return this === host.localStorage && key === VisibilityKey ? "true" : original.call(this, key);
    };
    Object.defineProperty(owner, "getItem", { ...descriptor, value: wrapped });
    visibility = { owner, descriptor, wrapped };
  }

  function restoreVisibility(): void {
    if (visibility === null) return;
    if (Object.getOwnPropertyDescriptor(visibility.owner, "getItem")?.value === visibility.wrapped) {
      Object.defineProperty(visibility.owner, "getItem", visibility.descriptor);
    }
    visibility = null;
  }

  function pauseBoundPage(): void {
    restoreVisibility();
    canResume = true;
    if (!ownsTiming) return;
    ownsTiming = false;
    if (binding === null || host.location.href !== binding.activity.documentUrl) return;
    const current = binding.store.getState();
    if (current.courseData.productId !== binding.activity.identity.course || current.courseData.pathId !== `PATH_${binding.activity.activityId}`) return;
    if (!current.app.core.paused) dispatch("PAUSE");
    if (binding.store.getState().timer.timeAtStart !== null) dispatch("PAUSE_TIMER", { currentTime: Math.round(host.performance.now()) });
  }

  function assertExercise(exercise: AutomationExercise, signal: AbortSignal): NativeState {
    signal.throwIfAborted();
    const current = state();
    if (current.currentPathstep?.rawPathStepData?.id !== exercise.stepId || current.courseData.pathStep !== exercise.index ||
      !binding!.activity.exercises.some((group) => group.stepId === exercise.stepId && group.index === exercise.index &&
        group.challenges === exercise.challenges && group.speech === exercise.speech)) {
      throw new Error("The current exercise changed before saving.");
    }
    if (current.app.core.paused || current.timer.timeAtStart === null) throw new Error("The native activity timer is paused.");
    return current;
  }

  function endpoint(kind: "path_scores" | "path_step_scores", stepId?: string): URL {
    const current = state();
    const tracking = current.app.core.trackingService;
    const base = new URL(tracking.url);
    if (base.protocol !== "https:" || base.hostname !== "tracking.rosettastone.com" || base.port ||
      !/^[\w.~-]+$/u.test(tracking.userId) || !tracking.accessKey || /[\r\n]/u.test(tracking.accessKey)) throw new Error("The tracking credentials are invalid.");
    const url = new URL(`users/${encodeURIComponent(tracking.userId)}/${kind}`, base);
    for (const field of IdentityFields) url.searchParams.set(field, binding!.activity.identity[field]);
    if (stepId !== undefined) url.searchParams.set("path_step_media_id", stepId);
    url.searchParams.set("_method", "GET");
    return url;
  }

  /** A brief connection drop is not a failure: wait (abortably, bounded) before any network work. */
  async function waitOnline(signal: AbortSignal): Promise<void> {
    const deadline = host.performance.now() + OfflineWaitMs;
    while (!host.navigator.onLine) {
      signal.throwIfAborted();
      if (host.performance.now() >= deadline) throw new Error("The browser stayed offline for 10 minutes. No retry was attempted.");
      const { promise, resolve, reject } = Promise.withResolvers<void>();
      const onAbort = (): void => reject(signal.reason);
      const timer = host.setTimeout(resolve, 1_000);
      signal.addEventListener("abort", onAbort, { once: true });
      try { await promise; } finally {
        host.clearTimeout(timer);
        signal.removeEventListener("abort", onAbort);
      }
    }
  }

  async function read(kind: "path_scores" | "path_step_scores", signal: AbortSignal, stepId?: string): Promise<Element> {
    signal.throwIfAborted();
    await waitOnline(signal);
    const url = endpoint(kind, stepId);
    const controller = new AbortController();
    const onAbort = (): void => controller.abort(signal.reason);
    signal.addEventListener("abort", onAbort, { once: true });
    const { promise: aborted, reject: rejectAbort } = Promise.withResolvers<never>();
    const abortRead = (): void => rejectAbort(controller.signal.reason);
    controller.signal.addEventListener("abort", abortRead, { once: true });
    const timeout = host.setTimeout(() => controller.abort(new Error("The tracking read timed out.")), RequestTimeoutMs);
    try {
      const response = await Promise.race([host.fetch(url, {
        method: "GET", cache: "no-store", signal: controller.signal,
        headers: { "content-type": "text/xml", "X-ROSETTASTONE-PROTOCOL-VERSION": "8", "X-ROSETTASTONE-SESSION-TOKEN": state().app.core.trackingService.accessKey },
      }), aborted]);
      if (!response.ok) throw new Error(`Tracking read failed with HTTP ${response.status}.`);
      const body = await Promise.race([response.text(), aborted]);
      signal.throwIfAborted();
      state();
      const root = parseXml(host, body);
      if (root.localName !== kind) throw new Error("Tracking returned an unexpected response type.");
      return root;
    } finally {
      if (timeout !== undefined) host.clearTimeout(timeout);
      signal.removeEventListener("abort", onAbort);
      controller.signal.removeEventListener("abort", abortRead);
    }
  }

  function observeSave(exercise: AutomationExercise, signal: AbortSignal): { promise: Promise<CapturedSave>; dispose(): void } {
    const original = host.fetch;
    const seen = new Set<string>();
    const stamps = new Map<string, string>();
    let delta = 0;
    let scores: CapturedSave["scores"] | null = null;
    let settled = false;
    const { promise, resolve: resolveSave, reject: rejectSave } = Promise.withResolvers<CapturedSave>();
    // A synchronous native dispatch failure may precede the caller's await.
    void promise.catch(() => undefined);
    const timeout = host.setTimeout(() => fail(new Error("The matched native exercise save timed out.")), 30_000);
    function fail(reason: unknown): void {
      if (settled) return;
      settled = true;
      rejectSave(reason);
    }
    const onAbort = (): void => fail(signal.reason);
    signal.addEventListener("abort", onAbort, { once: true });
    const wrapped: AutomationPageHost["fetch"] = (input, init) => {
      let captured: { kind: string; body: Promise<string> } | null = null;
      try {
        const request = input instanceof Request ? input : null;
        const url = new URL(request?.url ?? String(input), host.location.href);
        const method = (init?.method ?? request?.method ?? "GET").toUpperCase();
        const operation = (url.searchParams.get("_method") ?? url.searchParams.get("method") ?? method).toUpperCase();
        const kind = /\/(path_scores|path_step_scores)\/?$/u.exec(url.pathname)?.[1];
        const identity = binding!.activity.identity;
        if (method === "POST" && (operation === "POST" || operation === "PUT") && kind !== undefined &&
          url.hostname === "tracking.rosettastone.com" && IdentityFields.every((field) => url.searchParams.get(field) === identity[field]) &&
          (kind === "path_scores" || url.searchParams.get("path_step_media_id") === exercise.stepId)) {
          if (seen.has(kind)) fail(new Error("Concurrent native saves were detected; no retry was attempted."));
          seen.add(kind);
          let body: Promise<string>;
          if (typeof init?.body === "string") body = Promise.resolve(init.body);
          else if (request !== null && init?.body === undefined) body = request.clone().text();
          else body = new Request(input, init).text();
          captured = { kind, body };
        }
      } catch (cause) { fail(cause); }
      const response = original.call(host, input, init);
      if (captured !== null) {
        const { kind, body } = captured;
        void Promise.all([body, response]).then(async ([bodyText, saved]) => {
          signal.throwIfAborted();
          if (!saved.ok) throw new Error(`Native exercise save failed with HTTP ${saved.status}.`);
          const responseText = await saved.clone().text();
          if (responseText.trim()) parseXml(host, responseText);
          const xml = parseXml(host, bodyText);
          const stamp = xmlText(xml, "updated_at");
          if (!stamp) throw new Error("The native save has no correlation timestamp.");
          if (kind === "path_scores") {
            delta = integer(xml, "delta_time");
            scores = {
              score_correct: integer(xml, "score_correct"),
              score_incorrect: integer(xml, "score_incorrect"),
              score_skipped: integer(xml, "score_skipped"),
            };
          }
          stamps.set(kind, stamp);
          if (stamps.size === 2 && !settled) {
            if (stamps.get("path_scores") !== stamps.get("path_step_scores")) throw new Error("The native score saves did not correlate.");
            if (delta <= 0) throw new Error("The native save contained no elapsed activity time.");
            if (scores === null) throw new Error("The native aggregate score save was not captured.");
            settled = true;
            resolveSave({ delta, scores });
          }
        }).catch(fail);
      }
      return response;
    };
    host.fetch = wrapped;
    return {
      promise,
      dispose(): void {
        host.clearTimeout(timeout);
        signal.removeEventListener("abort", onAbort);
        if (host.fetch === wrapped) host.fetch = original;
      },
    };
  }

  /**
   * Sums elapsed time from every native aggregate write for this activity while a save is verified.
   * Rosetta may write on its own (e.g. skipping voice questions), and those real deltas also reach the server total.
   */
  function observeActivityTime(signal: AbortSignal): { settled(): Promise<ActivityTimeWrites>; dispose(): void } {
    const original = host.fetch;
    const pending = new Set<Promise<void>>();
    let delta = 0;
    let writes = 0;
    let latestScores: CapturedSave["scores"] | null = null;
    let failure: unknown = null;
    const wrapped: AutomationPageHost["fetch"] = (input, init) => {
      const response = original.call(host, input, init);
      try {
        const request = input instanceof Request ? input : null;
        const url = new URL(request?.url ?? String(input), host.location.href);
        const method = (init?.method ?? request?.method ?? "GET").toUpperCase();
        const operation = (url.searchParams.get("_method") ?? url.searchParams.get("method") ?? method).toUpperCase();
        const identity = binding!.activity.identity;
        if (method === "POST" && (operation === "POST" || operation === "PUT") && /\/path_scores\/?$/u.test(url.pathname) &&
          url.hostname === "tracking.rosettastone.com" && IdentityFields.every((field) => url.searchParams.get(field) === identity[field])) {
          let body: Promise<string>;
          if (typeof init?.body === "string") body = Promise.resolve(init.body);
          else if (request !== null && init?.body === undefined) body = request.clone().text();
          else body = new Request(input, init).text();
          writes += 1;
          const tracked = Promise.all([body, response]).then(([bodyText, saved]) => {
            if (!saved.ok) throw new Error(`Native activity time save failed with HTTP ${saved.status}.`);
            const xml = parseXml(host, bodyText);
            delta += integer(xml, "delta_time");
            latestScores = {
              score_correct: integer(xml, "score_correct"),
              score_incorrect: integer(xml, "score_incorrect"),
              score_skipped: integer(xml, "score_skipped"),
            };
          }).catch((cause: unknown) => { failure ??= cause; });
          pending.add(tracked);
          void tracked.finally(() => pending.delete(tracked));
        }
      } catch (cause) { failure ??= cause; }
      return response;
    };
    host.fetch = wrapped;
    return {
      async settled(): Promise<ActivityTimeWrites> {
        while (pending.size > 0) {
          signal.throwIfAborted();
          await Promise.all(pending);
        }
        if (failure !== null) throw failure;
        return { delta, writes, latestScores };
      },
      dispose(): void {
        if (host.fetch === wrapped) host.fetch = original;
      },
    };
  }
  function boundExercise(exercise: AutomationExercise): AutomationExercise {
    const selected = binding!.activity.exercises.find((group) =>
      group.stepId === exercise.stepId && group.index === exercise.index && group.challenges === exercise.challenges &&
      group.speech === exercise.speech
    );
    if (selected === undefined) throw new Error("The requested exercise is not part of this activity.");
    return selected;
  }

  function waitForStep(exercise: AutomationExercise, signal: AbortSignal, timeoutMessage: string): Promise<void> {
    signal.throwIfAborted();
    const { promise, resolve, reject } = Promise.withResolvers<void>();
    let unsubscribe = (): void => undefined;
    let settled = false;
    const timeout = host.setTimeout(() => finish(new Error(timeoutMessage)), RequestTimeoutMs);
    function finish(error?: unknown): void {
      if (settled) return;
      settled = true;
      unsubscribe();
      host.clearTimeout(timeout);
      signal.removeEventListener("abort", onAbort);
      if (error !== undefined) reject(error); else resolve();
    }
    function onAbort(): void { finish(signal.reason); }
    function inspect(): void {
      try {
        signal.throwIfAborted();
        const next = state();
        if (next.courseData.loaded && next.courseData.pathStep === exercise.index && next.currentPathstep.rawPathStepData.id === exercise.stepId) finish();
      } catch (cause) { finish(cause); }
    }
    signal.addEventListener("abort", onAbort, { once: true });
    unsubscribe = binding!.store.subscribe(inspect);
    try { signal.throwIfAborted(); dispatch("GO_TO_STEP", exercise.index); inspect(); } catch (cause) { finish(cause); }
    return promise;
  }

  async function advance(exercise: AutomationExercise, signal: AbortSignal): Promise<void> {
    signal.throwIfAborted();
    const current = state();
    const selected = boundExercise(exercise);
    const exercises = binding!.activity.exercises;
    const from = exercises.findIndex((group) => group.stepId === current.currentPathstep.rawPathStepData.id);
    if (from < 0 || exercises[from + 1]?.stepId !== selected.stepId || exercises[from + 1]?.index !== selected.index) {
      throw new Error("Only the next exercise in this activity may be opened.");
    }
    await waitForStep(selected, signal, "The next exercise did not finish loading.");
  }

  async function returnTo(exercise: AutomationExercise, signal: AbortSignal): Promise<void> {
    signal.throwIfAborted();
    state();
    await waitForStep(boundExercise(exercise), signal, "The exercise did not finish loading.");
  }

  return {
    readActivity(): AutomationActivity {
      const current = state();
      if (!current.courseData.loaded || current.courseData.runningPathStartUpChecks) throw new Error("The activity is still loading.");
      const stepId = current.currentPathstep?.rawPathStepData?.id;
      if (!binding!.activity.exercises.some((exercise) => exercise.stepId === stepId && exercise.index === current.courseData.pathStep)) {
        throw new Error("The current graded exercise is not ready.");
      }
      return { ...binding!.activity, currentStepId: stepId };
    },
    async readRecordedTime(signal): Promise<number> {
      state();
      const identity = binding!.activity.identity;
      // No row means this identity has no recorded time yet, so its verified total is zero.
      const row = findRow(await read("path_scores", signal), "path_score", (row) => matchesIdentity(row, identity, true));
      return row === null ? 0 : integer(row, "total_time");
    },
    keepAlive(): void {
      const current = state();
      bypassVisibility();
      ownsTiming = true;
      if (current.app.core.paused) {
        if (!canResume) throw new Error("The activity was paused outside automation.");
        dispatch("UNPAUSE");
      }
      canResume = false;
      dispatch("ROSETTASTONKS_AUTOMATION_KEEPALIVE");
      const timer = binding!.store.getState().timer;
      if (timer.timeAtStart === null || host.performance.now() - timer.timeAtStart >= 30_000) {
        dispatch("START_TIMER", { currentTime: Math.round(host.performance.now()) });
      }
    },
    pause: pauseBoundPage,
    restore(): void { pauseBoundPage(); restored = true; },
    async save(exercise, signal): Promise<number> {
      await waitOnline(signal);
      assertExercise(exercise, signal);
      const identity = binding!.activity.identity;
      const activityTime = observeActivityTime(signal);
      try {
      // A native write landing during the baseline read makes it ambiguous; re-read (never re-write) until stable.
      let before: Element | null;
      let baseline: ActivityTimeWrites;
      for (let attempt = 0; ; attempt += 1) {
        const writesBefore = (await activityTime.settled()).writes;
        before = findRow(await read("path_scores", signal), "path_score", (row) => matchesIdentity(row, identity, true));
        baseline = await activityTime.settled();
        if (baseline.writes === writesBefore) break;
        if (attempt >= 2) throw new Error("Rosetta kept saving while the baseline was read. No retry was attempted.");
      }
      const beforeTime = before === null ? 0 : integer(before, "total_time");
      const totalChallenges = binding!.activity.exercises.reduce((total, group) => total + group.challenges, 0);
      if (before !== null && integer(before, "number_of_challenges") !== totalChallenges) throw new Error("The server and page disagree about activity questions.");
      assertExercise(exercise, signal);
      dispatch("SAVE_PATHSTEP_PROGRESS", { rawData: { path_step_media_id: exercise.stepId, score_correct: exercise.challenges, score_incorrect: 0, score_skipped: 0 } });
      const observer = observeSave(exercise, signal);
      try {
        assertExercise(exercise, signal);
        dispatch("SAVE_PERFORMANCE", { stepId: exercise.stepId });
        const { delta, scores } = await observer.promise;
        assertExercise(exercise, signal);
        const steps = await read("path_step_scores", signal, exercise.stepId);
        const selected = selectRow(steps, "path_step_score", (row) => xmlText(row, "path_step_media_id") === exercise.stepId && matchesIdentity(row, identity, false));
        if (exercise.speech) assertVoiceCompleted(selected, exercise.challenges);
        else assertCompleted(selected, exercise.challenges);
        // Native writes may land while we read back; re-read (never re-write) until the total is stable.
        let after: Element;
        let recordedTime: number;
        let native: ActivityTimeWrites;
        for (let attempt = 0; ; attempt += 1) {
          const writesBefore = (await activityTime.settled()).writes;
          after = selectRow(await read("path_scores", signal), "path_score", (row) => matchesIdentity(row, identity, true));
          recordedTime = integer(after, "total_time");
          native = await activityTime.settled();
          if (native.writes === writesBefore || attempt >= 2) break;
        }
        const nativeDelta = native.delta - baseline.delta;
        if (recordedTime - beforeTime !== nativeDelta || nativeDelta < delta) {
          throw new Error("The server did not confirm the native elapsed-time increase. No retry was attempted.");
        }
        // Server scores must match whatever Rosetta wrote last (ours, or its own later write).
        const expectedScores = native.latestScores ?? scores;
        for (const field of ["score_correct", "score_incorrect", "score_skipped"] as const) {
          if (integer(after, field) !== expectedScores[field]) throw new Error("The server did not confirm the activity's aggregate scores.");
        }
        const aggregateTotal = scores.score_correct + scores.score_incorrect + scores.score_skipped;
        if (exercise.stepId === binding!.activity.exercises.at(-1)?.stepId && aggregateTotal >= totalChallenges &&
          xmlText(after, "complete") !== "true") {
          throw new Error("The server did not confirm final activity completion.");
        }
        return recordedTime;
      } finally { observer.dispose(); }
      } finally { activityTime.dispose(); }
    },
    advance,
    returnTo,
  };
}
