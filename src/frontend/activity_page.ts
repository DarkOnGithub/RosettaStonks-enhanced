import type { PathScoreActivityIdentity } from "../lib/path_score_verification.ts";
import type { PathScoreTimingTarget } from "../lib/path_score.ts";
import type { AutomationTarget } from "../lib/activity_automation.ts";

export type PrepareActivityPageResult =
  | "prepared"
  | "stale"
  | "unavailable"
  | "not-curriculum"
  | "mode-conflict"
  | "target-unavailable"
  | "hook-unavailable"
  | "automation-running"
  | "validation-running"
  | { error: string };

export interface PrepareActivityPageInput {
  expectedCourseId: string;
  expectedUnitName: string;
  expectedLessonName: string;
  expectedIndex: number;
  expectedTitle: string;
  expectedActivityId: string | null;
  expectedIdentity: PathScoreActivityIdentity | null;
  shouldEnablePayload: boolean;
  timingTarget: PathScoreTimingTarget | null;
  automationTarget: AutomationTarget | null;
  automationPendingTargetStorageKey: string;
  automationHookKey: string;
  automationQueue: string;
  automationQueueStorageKey: string;
  automationQueueErrorStorageKey: string;
  automationPrepareEvent: string;
  validationLeaseStorageKey: string;
  enabledStorageKey: string;
  pendingTargetStorageKey: string;
  automationLeaseStorageKey: string;
  toggleEventName: string;
  hookVersionKey: string;
  hookVersion: number;
}

/**
 * Validates the selected card in the MAIN-world Rosetta page and arms its
 * optional timing target. Keep this function self-contained: it is serialized
 * into browser.scripting.executeScript.
 */
export function prepareActivityPage(
  serializedInput: string,
): PrepareActivityPageResult {
  // Chrome's object-argument transport drops null properties; JSON preserves absent targets.
  const input = JSON.parse(serializedInput) as PrepareActivityPageInput;
  try {
    if (globalThis.sessionStorage.getItem(input.automationLeaseStorageKey) === "true") return "automation-running";
    if (globalThis.sessionStorage.getItem(input.validationLeaseStorageKey) !== null) return "validation-running";
  } catch (cause) {
    return { error: `Cannot read this tab's session storage: ${cause instanceof Error ? cause.message : String(cause)}` };
  }
  function firstLine(value: string): string {
    return value.split(/\r?\n/).map((line) => line.trim()).find((line) => line.length > 0) ?? "";
  }

  /** Reads the card's path from React's committed tree; a DOM node's own fiber may be a stale alternate. */
  function readPathId(element: HTMLElement): string | null {
    type Fiber = { memoizedProps?: Record<string, unknown> | null; child?: Fiber | null; sibling?: Fiber | null; stateNode?: unknown };
    const roots = new Set<Fiber>();
    for (const candidate of document.querySelectorAll("*")) {
      const record = candidate as unknown as Record<string, unknown>;
      const legacy = record._reactRootContainer as { _internalRoot?: { current?: Fiber }; current?: Fiber } | undefined;
      const legacyCurrent = legacy?._internalRoot?.current ?? legacy?.current;
      if (typeof legacyCurrent === "object" && legacyCurrent !== null) roots.add(legacyCurrent);
      for (const key of Object.getOwnPropertyNames(candidate)) {
        if (!key.startsWith("__reactContainer")) continue;
        const hostRoot = record[key] as { stateNode?: { current?: Fiber } } | null;
        const current = hostRoot?.stateNode?.current;
        if (typeof current === "object" && current !== null) roots.add(current);
      }
    }
    for (const root of roots) {
      const stack: { fiber: Fiber; pathId: string | null }[] = [{ fiber: root, pathId: null }];
      while (stack.length > 0) {
        const { fiber, pathId: inherited } = stack.pop()!;
        const path = fiber.memoizedProps?.path;
        const id = typeof path === "object" && path !== null && "id" in path ? path.id : undefined;
        const pathId = typeof id === "string" ? id : inherited;
        if (fiber.stateNode === element) return pathId;
        if (fiber.sibling) stack.push({ fiber: fiber.sibling, pathId: inherited });
        if (fiber.child) stack.push({ fiber: fiber.child, pathId });
      }
    }
    return null;
  }

  const pageUrl = new URL(globalThis.location.href);
  const pathParts = pageUrl.pathname.split("/").filter((part) => part.length > 0);
  let currentCourseId = pageUrl.pathname;
  if (pathParts[0] === "course" && pathParts[1] !== undefined) {
    try {
      currentCourseId = decodeURIComponent(pathParts[1]);
    } catch {
      return "not-curriculum";
    }
  }
  if (
    pageUrl.hostname !== "totale.rosettastone.com" ||
    pathParts.some((part) => /^PATH_/iu.test(part)) ||
    currentCourseId !== input.expectedCourseId
  ) {
    return "not-curriculum";
  }

  const lessonTabs = Array.from(document.querySelectorAll<HTMLElement>('[data-qa^="lesson-number-"]'));
  const selected = lessonTabs.find((tab) =>
    tab.getAttribute("aria-selected") === "true" ||
    tab.getAttribute("aria-current") === "page" ||
    tab.getAttribute("aria-current") === "true" ||
    tab.getAttribute("data-selected") === "true" ||
    tab.getAttribute("data-state") === "active" ||
    tab.classList.contains("selected") ||
    tab.classList.contains("active") ||
    tab.classList.contains("current")
  ) ?? lessonTabs.find((tab) => globalThis.getComputedStyle(tab).backgroundColor === "rgb(250, 250, 250)");
  if (selected === undefined) return "stale";
  const selectedLessonName = firstLine(selected.innerText || selected.textContent || "");
  const unitWrapper = selected.closest('[data-qa="course-menu-container"]') ?? selected.closest('[class*="UnitWrapper" i]');
  const unitNumber = unitWrapper?.querySelector<HTMLElement>('[data-qa="unit_number"]');
  const unitTitle = unitWrapper?.querySelector<HTMLElement>('[data-qa$="Title" i]');
  const numberText = unitNumber === null || unitNumber === undefined ? "" : firstLine(unitNumber.innerText || unitNumber.textContent || "");
  const titleText = unitTitle === null || unitTitle === undefined ? "" : firstLine(unitTitle.innerText || unitTitle.textContent || "");
  const selectedUnitName = numberText.length > 0 && titleText.length > 0 ? `${numberText} · ${titleText}` : numberText || titleText;
  if (selectedLessonName !== input.expectedLessonName || selectedUnitName !== input.expectedUnitName) return "stale";

  const cards = Array.from(document.querySelectorAll<HTMLElement>('[data-qa="path-badge"]'));
  const card = cards[input.expectedIndex];
  if (card === undefined || firstLine(card.innerText || card.textContent || "") !== input.expectedTitle) return "stale";
  const actualPathId = readPathId(card);
  if (input.expectedActivityId === null || actualPathId !== `PATH_${input.expectedActivityId}`) return "stale";
  const button = card.querySelector<HTMLButtonElement>("button") ?? card.querySelector<HTMLElement>('[role="button"]');
  if (button === null) return "unavailable";
  const disabled = button instanceof HTMLButtonElement ? button.disabled : button.getAttribute("aria-disabled") === "true";
  if (disabled) return "unavailable";

  if (input.automationTarget !== null && (input.shouldEnablePayload || input.timingTarget !== null)) return "mode-conflict";
  let automationQueue: unknown;
  try {
    automationQueue = JSON.parse(input.automationQueue);
  } catch {
    return "target-unavailable";
  }
  const validQueue = Array.isArray(automationQueue) && automationQueue.every((value) => {
    if (typeof value !== "object" || value === null) return false;
    const item = value as Record<string, unknown>;
    const identity = item.identity;
    if (typeof identity !== "object" || identity === null) return false;
    const fields = identity as Record<string, unknown>;
    return typeof item.activityId === "string" && /^\d+$/u.test(item.activityId) &&
      typeof item.title === "string" && item.title.length > 0 &&
      typeof item.targetTotalTimeMs === "number" && Number.isSafeInteger(item.targetTotalTimeMs) &&
      item.targetTotalTimeMs > 0 && item.targetTotalTimeMs <= 240 * 60_000 &&
      typeof fields.course === "string" && fields.course.length > 0 &&
      typeof fields.path_type === "string" && fields.path_type.length > 0 &&
      [fields.unit_index, fields.lesson_index, fields.occurrence].every((field) =>
        typeof field === "string" && /^\d+$/u.test(field)
      );
  });
  if (!validQueue) return "target-unavailable";
  if ((automationQueue as unknown[]).length > 0 && input.automationTarget === null) return "mode-conflict";
  if (input.shouldEnablePayload && input.timingTarget === null) return "target-unavailable";
  const preparedTarget = input.automationTarget ?? input.timingTarget;
  if (preparedTarget !== null) {
    if (input.expectedIdentity === null || preparedTarget.activityId !== input.expectedActivityId) return "target-unavailable";
    const identity = preparedTarget.identity;
    if (
      identity.course !== input.expectedIdentity.course ||
      identity.unit_index !== input.expectedIdentity.unit_index ||
      identity.lesson_index !== input.expectedIdentity.lesson_index ||
      identity.path_type !== input.expectedIdentity.path_type ||
      identity.occurrence !== input.expectedIdentity.occurrence
    ) return "stale";
  }

  if (input.timingTarget !== null) {
    const host = globalThis as typeof globalThis & Record<string, unknown>;
    if (host[input.hookVersionKey] !== input.hookVersion) return "hook-unavailable";
  }
  const automationHook = (globalThis as unknown as Record<string, unknown>)[input.automationHookKey] as
    { activity?: unknown; command?: unknown; preferContinue?: unknown } | undefined;
  const preferContinue = automationHook?.preferContinue;
  if (typeof preferContinue !== "function") return "hook-unavailable";
  if (input.automationTarget !== null &&
    (typeof automationHook?.activity !== "function" || typeof automationHook?.command !== "function")) return "hook-unavailable";

  try {
    globalThis.sessionStorage.setItem(input.enabledStorageKey, input.shouldEnablePayload ? "true" : "false");
    if (input.timingTarget !== null) globalThis.sessionStorage.setItem(input.pendingTargetStorageKey, JSON.stringify(input.timingTarget));
    else globalThis.sessionStorage.removeItem(input.pendingTargetStorageKey);
    if (input.automationTarget !== null && (automationQueue as unknown[]).length > 0) {
      globalThis.sessionStorage.setItem(input.automationQueueStorageKey, JSON.stringify(automationQueue));
    } else {
      globalThis.sessionStorage.removeItem(input.automationQueueStorageKey);
    }
    globalThis.sessionStorage.removeItem(input.automationQueueErrorStorageKey);
    if (input.automationTarget !== null) globalThis.sessionStorage.setItem(input.automationPendingTargetStorageKey, JSON.stringify(input.automationTarget));
    else globalThis.sessionStorage.removeItem(input.automationPendingTargetStorageKey);
    globalThis.dispatchEvent(new Event(input.toggleEventName));
    globalThis.dispatchEvent(new Event(input.automationPrepareEvent));
  } catch (cause) {
    try { globalThis.sessionStorage.removeItem(input.automationPendingTargetStorageKey); } catch { /* Storage is unavailable. */ }
    try { globalThis.sessionStorage.removeItem(input.automationQueueStorageKey); } catch { /* Storage is unavailable. */ }
    return { error: `Could not arm this tab: ${cause instanceof Error ? cause.message : String(cause)}` };
  }
  let restoreContinue: () => void;
  try {
    const cleanup = preferContinue.call(automationHook);
    if (typeof cleanup !== "function") throw new Error("Continue preference did not provide cleanup.");
    restoreContinue = cleanup as () => void;
  } catch (cause) {
    try { globalThis.sessionStorage.removeItem(input.automationPendingTargetStorageKey); } catch { /* Storage is unavailable. */ }
    try { globalThis.sessionStorage.removeItem(input.automationQueueStorageKey); } catch { /* Storage is unavailable. */ }
    return { error: `Could not prepare to continue: ${cause instanceof Error ? cause.message : String(cause)}` };
  }
  try {
    button.click();
  } catch (cause) {
    let cleanupError: unknown = null;
    try { restoreContinue(); } catch (restoreCause) { cleanupError = restoreCause; }
    try { globalThis.sessionStorage.removeItem(input.automationPendingTargetStorageKey); } catch { /* Storage is unavailable. */ }
    const message = cause instanceof Error ? cause.message : String(cause);
    try { globalThis.sessionStorage.removeItem(input.automationQueueStorageKey); } catch { /* Storage is unavailable. */ }
    const cleanupMessage = cleanupError === null ? "" : ` Continue preference cleanup failed: ${cleanupError instanceof Error ? cleanupError.message : String(cleanupError)}`;
    return { error: `Could not start this activity: ${message}${cleanupMessage}` };
  }
  return "prepared";
}
