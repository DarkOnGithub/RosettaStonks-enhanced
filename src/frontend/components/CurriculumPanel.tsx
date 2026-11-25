import React, { JSX, useEffect, useRef, useState } from "react";
import { getTab } from "../../lib/product.ts";
import {
  ActivityCard,
  createActivityKey,
  createLessonKey,
  CurriculumEstimatesStorageKey,
  ManualMinutesMax,
  ManualMinutesMin,
  isValidManualMinutes,
} from "../../lib/curriculum.ts";
import {
  calculatePerActivityDeltaTimeMs,
  PathScoreLessonCountsStorageKey,
  PathScoreCurrentLessonStorageKey,
  PathScorePayloadEnabledStorageKey,
  PathScorePayloadSettingStorageKey,
  PathScorePendingTargetStorageKey,
  PathScoreToggleEvent,
  type PathScoreTimingTarget,
} from "../../lib/path_score.ts";

interface CurriculumSnapshot {
  courseId: string;
  unitName: string;
  lessonName: string;
  lessonKey: string;
  deltaTimesSent: number;
  activities: ActivityCard[];
}

type PageReadResult =
  | { kind: "ok"; snapshot: CurriculumSnapshot }
  | { kind: "error"; message: string };

type StartResult =
  | "started"
  | "stale"
  | "unavailable"
  | "not-curriculum"
  | "payload-unavailable";

interface StoredEstimates {
  [key: string]: number;
}

interface PreviousLessonProgress {
  lessonKey: string;
  unitName: string;
  lessonName: string;
  deltaTimesSent: number;
}

function asErrorMessage(error: unknown, fallback: string): string {
  return error instanceof Error && error.message.length > 0
    ? error.message
    : fallback;
}

function readStoredEstimates(value: unknown): StoredEstimates {
  if (value === null || typeof value !== "object") return {};

  const estimates: StoredEstimates = {};
  for (const [key, rawValue] of Object.entries(value)) {
    if (typeof rawValue === "number" && Number.isSafeInteger(rawValue)) {
      estimates[key] = rawValue;
    }
  }
  return estimates;
}

interface LessonTimingPlan {
  totalMinutes: number;
  availableActivityCount: number;
  missingEstimateCount: number;
  perActivityMs: number | null;
}

function getActivityEstimateMinutes(
  activity: ActivityCard,
  estimates: Record<string, string>,
): number | null {
  if (activity.recommendedMinutes !== null) return activity.recommendedMinutes;

  const key = createActivityKey(
    activity.courseId,
    activity.unitName,
    activity.lessonName,
    activity.index,
    activity.title,
  );
  const estimate = estimates[key];
  return estimate !== undefined && isValidManualMinutes(estimate)
    ? Number(estimate.trim())
    : null;
}

function getLessonTimingPlan(
  snapshot: CurriculumSnapshot,
  estimates: Record<string, string>,
): LessonTimingPlan {
  const availableActivities = snapshot.activities.filter((activity) => activity.available);
  const activityMinutes = availableActivities.map((activity) =>
    getActivityEstimateMinutes(activity, estimates)
  );
  const knownMinutes = activityMinutes.filter((minutes): minutes is number =>
    minutes !== null
  );
  const missingEstimateCount = activityMinutes.length - knownMinutes.length;

  return {
    totalMinutes: knownMinutes.reduce((total, minutes) => total + minutes, 0),
    availableActivityCount: availableActivities.length,
    missingEstimateCount,
    perActivityMs: missingEstimateCount === 0
      ? calculatePerActivityDeltaTimeMs(knownMinutes, 1)
      : null,
  };
}

async function readEstimates(): Promise<StoredEstimates> {
  const result = await browser.storage.session.get(CurriculumEstimatesStorageKey);
  return readStoredEstimates(result[CurriculumEstimatesStorageKey]);
}

async function readLastLessonProgress(): Promise<PreviousLessonProgress | null> {
  try {
    const stored = await browser.storage.session.get(PathScoreCurrentLessonStorageKey);
    const rawContext = stored[PathScoreCurrentLessonStorageKey];
    if (typeof rawContext !== "object" || rawContext === null) return null;

    const context = rawContext as Partial<PreviousLessonProgress>;
    if (
      typeof context.lessonKey !== "string" ||
      typeof context.unitName !== "string" ||
      typeof context.lessonName !== "string"
    ) {
      return null;
    }

    const tab = await getTab();
    if (typeof tab.id !== "number") return null;
    const execution = await browser.scripting.executeScript({
      target: { tabId: tab.id },
      world: "MAIN",
      args: [PathScoreLessonCountsStorageKey, context.lessonKey],
      func: (countsStorageKey: string, lessonKey: string): number => {
        try {
          const rawCounts = globalThis.sessionStorage.getItem(countsStorageKey);
          const parsed: unknown = rawCounts ? JSON.parse(rawCounts) : {};
          if (typeof parsed !== "object" || parsed === null) return 0;
          const count = (parsed as Record<string, unknown>)[lessonKey];
          return typeof count === "number" && Number.isSafeInteger(count) && count >= 0
            ? count
            : 0;
        } catch {
          return 0;
        }
      },
    });
    const deltaTimesSent = execution[0]?.result;
    return {
      lessonKey: context.lessonKey,
      unitName: context.unitName,
      lessonName: context.lessonName,
      deltaTimesSent: typeof deltaTimesSent === "number" ? deltaTimesSent : 0,
    };
  } catch {
    return null;
  }
}

async function scanCurrentTab(): Promise<PageReadResult> {
  let tabId: number;
  try {
    const tab = await getTab();
    if (typeof tab.id !== "number") {
      return {
        kind: "error",
        message: "Open a Rosetta Foundations curriculum page to view activities.",
      };
    }
    tabId = tab.id;
  } catch {
    return {
      kind: "error",
      message: "Open a Rosetta Foundations curriculum page to view activities.",
    };
  }

  try {
    const execution = await browser.scripting.executeScript({
      target: { tabId },
      args: [PathScoreLessonCountsStorageKey],
      world: "MAIN",
      func: (countsStorageKey: string): PageReadResult => {
        function firstLine(value: string): string {
          return value
            .split(/\r?\n/)
            .map((line) => line.trim())
            .find((line) => line.length > 0) ?? "";
        }
        function recommendedMinutes(value: string): number | null {
          const match = /(?<![\p{L}\d.,])(\d{1,9})(?![\d.,])\s*(?:minutes?|mins?|minutos?|minuti|minuten|分钟|分|분|دقائق?|минут(?:ы|а)?)/iu.exec(value);
          if (match === null) return null;
          const minutes = Number(match[1]);
          return Number.isSafeInteger(minutes) && minutes > 0 ? minutes : null;
        }

        function selectedLessonTab(
          tabs: HTMLElement[],
        ): HTMLElement | undefined {
          const selected = tabs.find((tab) =>
            tab.getAttribute("aria-selected") === "true" ||
            tab.getAttribute("aria-current") === "page" ||
            tab.getAttribute("aria-current") === "true" ||
            tab.getAttribute("data-selected") === "true" ||
            tab.getAttribute("data-state") === "active" ||
            tab.classList.contains("selected") ||
            tab.classList.contains("active") ||
            tab.classList.contains("current")
          );
          if (selected !== undefined) return selected;
          return tabs.find((tab) =>
            globalThis.getComputedStyle(tab).backgroundColor === "rgb(250, 250, 250)"
          );
        }

        function unitLabel(selected: HTMLElement): string {
          const wrapper = selected.closest('[data-qa="course-menu-container"]') ??
            selected.closest('[class*="UnitWrapper" i]');
          const number = wrapper?.querySelector<HTMLElement>(
            '[data-qa="unit_number"]',
          );
          const title = wrapper?.querySelector<HTMLElement>(
            '[data-qa$="Title" i]',
          );
          const numberText = number === null || number === undefined
            ? ""
            : firstLine(number.innerText || number.textContent || "");
          const titleText = title === null || title === undefined
            ? ""
            : firstLine(title.innerText || title.textContent || "");
          if (numberText.length > 0 && titleText.length > 0) {
            return `${numberText} · ${titleText}`;
          }
          return numberText || titleText;
        }

        const pageUrl = new URL(globalThis.location.href);
        if (pageUrl.hostname !== "totale.rosettastone.com") {
          return {
            kind: "error",
            message: "Open a Rosetta Foundations curriculum page to view activities.",
          };
        }

        const pathParts = pageUrl.pathname.split("/").filter((part) => part.length > 0);
        if (pathParts.some((part) => /^PATH_/iu.test(part))) {
          return {
            kind: "error",
            message: "Open the curriculum page to view activities, not an exercise.",
          };
        }

        let courseId = pageUrl.pathname;
        if (pathParts[0] === "course" && pathParts[1] !== undefined) {
          try {
            courseId = decodeURIComponent(pathParts[1]);
          } catch {
            return {
              kind: "error",
              message: "Open a Rosetta Foundations curriculum page to view activities.",
            };
          }
        }

        const lessonTabs = Array.from(
          document.querySelectorAll<HTMLElement>('[data-qa^="lesson-number-"]'),
        );
        const selected = selectedLessonTab(lessonTabs);
        if (selected === undefined) {
          return {
            kind: "error",
            message: "No selected lesson was found on this curriculum page.",
          };
        }

        const lessonName = firstLine(selected.innerText || selected.textContent || "");
        const unitName = unitLabel(selected);
        if (lessonName.length === 0 || unitName.length === 0) {
          return {
            kind: "error",
            message: "The current unit or lesson could not be identified. Refresh and try again.",
          };
        }

        const lessonKey = `curriculum_lesson:${JSON.stringify([
          courseId,
          unitName,
          lessonName,
        ])}`;
        let deltaTimesSent = 0;
        try {
          const rawCounts = globalThis.sessionStorage.getItem(countsStorageKey);
          const parsed: unknown = rawCounts ? JSON.parse(rawCounts) : {};
          if (typeof parsed === "object" && parsed !== null) {
            const count = (parsed as Record<string, unknown>)[lessonKey];
            if (typeof count === "number" && Number.isSafeInteger(count) && count >= 0) {
              deltaTimesSent = count;
            }
          }
        } catch {
          // Timing counters are optional; activity discovery can still succeed.
        }

        const cards = Array.from(
          document.querySelectorAll<HTMLElement>('[data-qa="path-badge"]'),
        );
        const activities = cards.map((card, index): ActivityCard => {
          const text = card.innerText || card.textContent || "";
          const button = card.querySelector<HTMLButtonElement>("button") ??
            card.querySelector<HTMLElement>('[role="button"]');
          const disabled = button !== null &&
            (button instanceof HTMLButtonElement
              ? button.disabled
              : button.getAttribute("aria-disabled") === "true");

          return {
            courseId,
            unitName,
            lessonName,
            index,
            title: firstLine(text) || `Activity ${index + 1}`,
            recommendedMinutes: recommendedMinutes(text),
            available: button !== null && !disabled,
          };
        });

        return {
          kind: "ok",
          snapshot: {
            courseId,
            unitName,
            lessonName,
            lessonKey,
            deltaTimesSent,
            activities,
          },
        };
      },
    });

    const result = execution[0]?.result as PageReadResult | undefined;
    return result ?? {
      kind: "error",
      message: "The current page could not be read. Refresh and try again.",
    };
  } catch (error) {
    return {
      kind: "error",
      message: asErrorMessage(
        error,
        "The current page could not be read. Refresh and try again.",
      ),
    };
  }
}

async function startActivity(
  activity: ActivityCard,
  payloadEnabled: boolean,
  payloadTarget: PathScoreTimingTarget | null,
): Promise<StartResult> {
  let tabId: number;
  try {
    const tab = await getTab();
    if (typeof tab.id !== "number") return "stale";
    tabId = tab.id;
  } catch {
    return "stale";
  }

  try {
    const execution = await browser.scripting.executeScript({
      target: { tabId },
      world: "MAIN",
      args: [
        activity.courseId,
        activity.unitName,
        activity.lessonName,
        activity.index,
        activity.title,
        payloadEnabled,
        payloadTarget,
        PathScorePayloadEnabledStorageKey,
        PathScorePendingTargetStorageKey,
        PathScoreToggleEvent,
      ],
      func: (
        expectedCourseId: string,
        expectedUnitName: string,
        expectedLessonName: string,
        expectedIndex: number,
        expectedTitle: string,
        shouldEnablePayload: boolean,
        timingTarget: PathScoreTimingTarget | null,
        enabledStorageKey: string,
        pendingTargetStorageKey: string,
        toggleEventName: string,
      ): StartResult => {
        function firstLine(value: string): string {
          return value
            .split(/\r?\n/)
            .map((line) => line.trim())
            .find((line) => line.length > 0) ?? "";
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
          currentCourseId !== expectedCourseId
        ) {
          return "not-curriculum";
        }

        const lessonTabs = Array.from(
          document.querySelectorAll<HTMLElement>('[data-qa^="lesson-number-"]'),
        );
        const selectedByState = lessonTabs.find((tab) =>
          tab.getAttribute("aria-selected") === "true" ||
          tab.getAttribute("aria-current") === "page" ||
          tab.getAttribute("aria-current") === "true" ||
          tab.getAttribute("data-selected") === "true" ||
          tab.getAttribute("data-state") === "active" ||
          tab.classList.contains("selected") ||
          tab.classList.contains("active") ||
          tab.classList.contains("current")
        );
        const selected = selectedByState ?? lessonTabs.find((tab) =>
          globalThis.getComputedStyle(tab).backgroundColor === "rgb(250, 250, 250)"
        );
        if (selected === undefined) return "stale";

        const selectedLessonName = firstLine(
          selected.innerText || selected.textContent || "",
        );
        const unitWrapper = selected.closest('[data-qa="course-menu-container"]') ??
          selected.closest('[class*="UnitWrapper" i]');
        const unitNumber = unitWrapper?.querySelector<HTMLElement>(
          '[data-qa="unit_number"]',
        );
        const unitTitle = unitWrapper?.querySelector<HTMLElement>(
          '[data-qa$="Title" i]',
        );
        const numberText = unitNumber === null || unitNumber === undefined
          ? ""
          : firstLine(unitNumber.innerText || unitNumber.textContent || "");
        const titleText = unitTitle === null || unitTitle === undefined
          ? ""
          : firstLine(unitTitle.innerText || unitTitle.textContent || "");
        const selectedUnitName = numberText.length > 0 && titleText.length > 0
          ? `${numberText} · ${titleText}`
          : numberText || titleText;
        if (
          selectedLessonName !== expectedLessonName ||
          selectedUnitName !== expectedUnitName
        ) {
          return "stale";
        }

        const cards = Array.from(
          document.querySelectorAll<HTMLElement>('[data-qa="path-badge"]'),
        );
        const card = cards[expectedIndex];
        if (card === undefined) return "stale";
        const title = firstLine(card.innerText || card.textContent || "");
        if (title !== expectedTitle) return "stale";

        const button = card.querySelector<HTMLButtonElement>("button") ??
          card.querySelector<HTMLElement>('[role="button"]');
        if (button === null) return "unavailable";
        const disabled = button instanceof HTMLButtonElement
          ? button.disabled
          : button.getAttribute("aria-disabled") === "true";
        if (disabled) return "unavailable";

        if (shouldEnablePayload && timingTarget === null) {
          return "payload-unavailable";
        }
        try {
          globalThis.sessionStorage.setItem(
            enabledStorageKey,
            shouldEnablePayload ? "true" : "false",
          );
          if (timingTarget !== null) {
            globalThis.sessionStorage.setItem(
              pendingTargetStorageKey,
              JSON.stringify(timingTarget),
            );
          } else {
            globalThis.sessionStorage.removeItem(pendingTargetStorageKey);
          }
          globalThis.dispatchEvent(new Event(toggleEventName));
        } catch {
          return "payload-unavailable";
        }

        try {
          button.click();
        } catch {
          globalThis.sessionStorage.removeItem(pendingTargetStorageKey);
          return "unavailable";
        }
        return "started";


      },
    });

    return (execution[0]?.result as StartResult | undefined) ?? "stale";
  } catch {
    return "stale";
  }
}

export default function CurriculumPanel(): JSX.Element {
  const [snapshot, setSnapshot] = useState<CurriculumSnapshot | null>(null);
  const [previousLessonProgress, setPreviousLessonProgress] = useState<PreviousLessonProgress | null>(null);
  const [estimates, setEstimates] = useState<Record<string, string>>({});
  const [error, setError] = useState<string | null>(null);
  const [status, setStatus] = useState<string | null>(null);
  const [isLoading, setIsLoading] = useState<boolean>(false);
  const [startingKey, setStartingKey] = useState<string | null>(null);
  const [payloadModificationEnabled, setPayloadModificationEnabled] = useState(false);
  const [payloadSettingsLoading, setPayloadSettingsLoading] = useState(true);
  const [isChangingPayloadSetting, setIsChangingPayloadSetting] = useState(false);
  const requestId = useRef<number>(0);
  const estimateValues = useRef<StoredEstimates>({});
  const storageWrites = useRef<Promise<void>>(Promise.resolve());

  async function loadPayloadSetting(): Promise<void> {
    try {
      const stored = await browser.storage.session.get(PathScorePayloadSettingStorageKey);
      const enabled = stored[PathScorePayloadSettingStorageKey] === true;
      setPayloadModificationEnabled(enabled);
      if (!enabled) await setPagePayloadSetting(false);
    } catch {
      setPayloadModificationEnabled(false);
      setError("Could not read the payload modification setting.");
    } finally {
      setPayloadSettingsLoading(false);
    }
  }

  async function setPagePayloadSetting(enabled: boolean): Promise<boolean> {
    try {
      const tab = await getTab();
      if (typeof tab.id !== "number") return false;
      const execution = await browser.scripting.executeScript({
        target: { tabId: tab.id },
        world: "MAIN",
        args: [
          enabled,
          PathScorePayloadEnabledStorageKey,
          PathScorePendingTargetStorageKey,
          PathScoreToggleEvent,
        ],
        func: (
          shouldEnable: boolean,
          enabledStorageKey: string,
          pendingTargetStorageKey: string,
          toggleEventName: string,
        ): boolean => {
          try {
            globalThis.sessionStorage.setItem(
              enabledStorageKey,
              shouldEnable ? "true" : "false",
            );
            if (!shouldEnable) {
              globalThis.sessionStorage.removeItem(pendingTargetStorageKey);
            }
            globalThis.dispatchEvent(new Event(toggleEventName));
            return true;
          } catch {
            return false;
          }
        },
      });
      return execution[0]?.result === true;
    } catch {
      return false;
    }
  }

  async function handlePayloadToggle(): Promise<void> {
    const enabled = !payloadModificationEnabled;
    setIsChangingPayloadSetting(true);
    setError(null);
    try {
      await browser.storage.session.set({
        [PathScorePayloadSettingStorageKey]: enabled,
      });
      setPayloadModificationEnabled(enabled);
      if (!enabled && !(await setPagePayloadSetting(false))) {
        setError(
          "Payload modification is disabled for future starts; this tab could not be updated.",
        );
      }
    } catch {
      setError("Could not save the payload modification setting.");
    } finally {
      setIsChangingPayloadSetting(false);
    }
  }

  async function refreshCatalog(): Promise<void> {
    const currentRequest = requestId.current + 1;
    requestId.current = currentRequest;
    setIsLoading(true);
    setError(null);
    setStatus(null);

    const result = await scanCurrentTab();
    if (requestId.current !== currentRequest) return;
    if (result.kind === "error") {
      setSnapshot(null);
      const progress = await readLastLessonProgress();
      if (requestId.current !== currentRequest) return;
      setPreviousLessonProgress(progress);
      setIsLoading(false);
      if (
        progress !== null &&
        result.message === "Open the curriculum page to view activities, not an exercise."
      ) {
        setStatus(`Exercise in progress: ${progress.unitName} · ${progress.lessonName}.`);
        return;
      }
      setError(result.message);
      return;
    }

    setPreviousLessonProgress(null);

    setSnapshot(result.snapshot);
    try {
      const stored = await readEstimates();
      if (requestId.current !== currentRequest) return;
      estimateValues.current = stored;
      const values: Record<string, string> = {};
      for (const activity of result.snapshot.activities) {
        const key = createActivityKey(
          activity.courseId,
          activity.unitName,
          activity.lessonName,
          activity.index,
          activity.title,
        );
        const value = stored[key];
        if (value !== undefined && isValidManualMinutes(String(value))) {
          values[key] = String(value);
        }
      }
      setEstimates(values);
      setIsLoading(false);
    } catch {
      setIsLoading(false);
      setError("Could not read saved activity estimates from session storage.");
    }
  }

  useEffect(() => {
    void refreshCatalog();
    void loadPayloadSetting();
  }, []);

  useEffect(() => {
    const onStorageChanged = (
      changes: Record<string, { newValue?: unknown }>,
      areaName: string,
    ): void => {
      const settingChange = changes[PathScorePayloadSettingStorageKey];
      if (
        areaName !== "session" ||
        settingChange === undefined ||
        settingChange.newValue !== undefined
      ) {
        return;
      }
      setPayloadModificationEnabled(false);
      void setPagePayloadSetting(false);
    };

    browser.storage.onChanged.addListener(onStorageChanged);
    return () => browser.storage.onChanged.removeListener(onStorageChanged);
  }, []);

  function saveEstimate(key: string, text: string): void {
    const next = { ...estimateValues.current };
    if (isValidManualMinutes(text)) next[key] = Number(text.trim());
    else delete next[key];
    estimateValues.current = next;

    storageWrites.current = storageWrites.current
      .then(async () => {
        await browser.storage.session.set({
          [CurriculumEstimatesStorageKey]: next,
        });
      })
      .catch(() => {
        setError("Could not save activity estimates to session storage.");
      });
  }

  async function handleStart(activity: ActivityCard): Promise<void> {
    const key = createActivityKey(
      activity.courseId,
      activity.unitName,
      activity.lessonName,
      activity.index,
      activity.title,
    );
    const lessonKey = createLessonKey(
      activity.courseId,
      activity.unitName,
      activity.lessonName,
    );
    if (
      payloadSettingsLoading ||
      isChangingPayloadSetting ||
      !activity.available ||
      getActivityEstimateMinutes(activity, estimates) === null
    ) {
      return;
    }

    let payloadTarget: PathScoreTimingTarget | null = null;
    if (payloadModificationEnabled) {
      if (snapshot === null) {
        setError("Refresh the lesson before starting with payload modification enabled.");
        return;
      }

      const plan = getLessonTimingPlan(snapshot, estimates);
      if (
        plan.availableActivityCount === 0 ||
        plan.missingEstimateCount > 0 ||
        plan.perActivityMs === null
      ) {
        setError("Add a valid time estimate for every available activity first.");
        return;
      }

      const activityMinutes: number[] = [];
      for (const lessonActivity of snapshot.activities) {
        if (!lessonActivity.available) continue;
        const minutes = getActivityEstimateMinutes(lessonActivity, estimates);
        if (minutes === null) {
          setError("Add a valid time estimate for every available activity first.");
          return;
        }
        activityMinutes.push(minutes);
      }

      const deltaTimeMs = calculatePerActivityDeltaTimeMs(
        activityMinutes,
        0.95 + Math.random() * 0.1,
      );
      if (deltaTimeMs === null) {
        setError("Could not calculate a valid activity time.");
        return;
      }

      payloadTarget = {
        lessonKey,
        deltaTimeMs,
        expiresAt: Date.now() + 15 * 60_000,
      };
    }

    setStartingKey(key);
    setError(null);
    setStatus(null);
    try {
      await browser.storage.session.set({
        [PathScoreCurrentLessonStorageKey]: {
          lessonKey,
          unitName: activity.unitName,
          lessonName: activity.lessonName,
        },
      });
    } catch {
      setError("Could not save lesson counter context; the activity was not started.");
      setStartingKey(null);
      return;
    }

    const result = await startActivity(
      activity,
      payloadModificationEnabled,
      payloadTarget,
    );
    setStartingKey(null);
    if (result === "started") {
      setStatus(
        payloadModificationEnabled
          ? `Started “${activity.title}”. At most one final path_score will be sent when leaving the activity.`
          : `Started “${activity.title}” with normal tracking payloads.`,
      );
      return;
    }
    if (result === "unavailable") {
      setError("This activity is no longer available. Refresh the catalog and try again.");
      return;
    }
    if (result === "payload-unavailable") {
      setError("Could not prepare payload timing in this tab; the activity was not started.");
      return;
    }
    setError("This activity is stale. Refresh the catalog and try again.");
  }
  const timingPlan = snapshot === null
    ? null
    : getLessonTimingPlan(snapshot, estimates);

  return (
    <section className="curriculum-panel">
      <header className="curriculum-header">
        <h2>Rosetta Foundations activities</h2>
        <button type="button" onClick={() => void refreshCatalog()} disabled={isLoading}>
          {isLoading ? "Refreshing…" : "Refresh"}
        </button>
      </header>
      <div className="payload-controls">
        <button
          type="button"
          className="payload-toggle"
          disabled={payloadSettingsLoading || isChangingPayloadSetting}
          onClick={() => void handlePayloadToggle()}
        >
          {payloadSettingsLoading
            ? "Loading…"
            : payloadModificationEnabled
            ? "Disable payload modification"
            : "Enable payload modification"}
        </button>
        {snapshot !== null && (
          <span className="curriculum-status">
            Modified delta_time requests sent through this lesson: {snapshot.deltaTimesSent}
          </span>
        )}
        {snapshot === null && previousLessonProgress !== null && (
          <span className="curriculum-status">
            Modified delta_time requests sent through {previousLessonProgress.unitName} · {previousLessonProgress.lessonName}: {previousLessonProgress.deltaTimesSent}
          </span>
        )}
      </div>
      <p className="curriculum-status">
        Scanning and starting activities stay manual. Payload changes are opt-in; path_step_score requests are unchanged.
      </p>
      {snapshot !== null && (
        <p className="curriculum-status">
          Showing only the currently selected unit and lesson: {snapshot.unitName} · {snapshot.lessonName}.
        </p>
      )}
      {payloadModificationEnabled && snapshot !== null && timingPlan !== null && (
        <p className="curriculum-status" role="note">
          {timingPlan.availableActivityCount === 0
            ? "No available activities to time."
            : timingPlan.missingEstimateCount > 0
            ? `Add estimates for ${timingPlan.missingEstimateCount} available activities before starting with payload changes.`
            : timingPlan.perActivityMs === null
            ? "The available activity times could not be combined."
            : `Lesson estimate: ${timingPlan.totalMinutes.toFixed(2)} min across ${timingPlan.availableActivityCount} available activities; each path_score gets about ${(timingPlan.perActivityMs / 60_000).toFixed(2)} min (±5%).`}
        </p>
      )}
      {status !== null && <p className="curriculum-status" role="status">{status}</p>}
      {error !== null && <p className="curriculum-error" role="alert">{error}</p>}
      {snapshot !== null && snapshot.activities.length === 0 && (
        <p className="curriculum-status">No activities were found for the selected lesson.</p>
      )}
      {snapshot !== null && snapshot.activities.length > 0 && (
        <div className="activity-list">
          {snapshot.activities.map((activity) => {
            const key = createActivityKey(
              activity.courseId,
              activity.unitName,
              activity.lessonName,
              activity.index,
              activity.title,
            );
            const estimate = estimates[key] ?? "";
            const hasEstimate = getActivityEstimateMinutes(activity, estimates) !== null;
            const timingReady = !payloadModificationEnabled ||
              (timingPlan !== null &&
                timingPlan.availableActivityCount > 0 &&
                timingPlan.missingEstimateCount === 0 &&
                timingPlan.perActivityMs !== null);
            const canStart = activity.available && hasEstimate && timingReady &&
              !payloadSettingsLoading &&
              !isChangingPayloadSetting;
            let startLabel = activity.available ? "Start" : "Unavailable";
            if (startingKey === key) startLabel = "Starting…";
            return (
              <article className="activity-card" key={key}>
                <h3>{activity.title}</h3>
                <p className="activity-duration">
                  {activity.recommendedMinutes === null
                    ? "No recommended time"
                    : `${activity.recommendedMinutes} minutes recommended`}
                </p>
                {activity.recommendedMinutes === null && (
                  <label className="activity-estimate">
                    Estimate (minutes)
                    <input
                      type="number"
                      min={ManualMinutesMin}
                      max={ManualMinutesMax}
                      step={1}
                      value={estimate}
                      onChange={(event) => {
                        const value = event.target.value;
                        setEstimates((current) => ({ ...current, [key]: value }));
                        saveEstimate(key, value);
                      }}
                      aria-label={`Estimated minutes for ${activity.title}`}
                    />
                  </label>
                )}
                <button
                  type="button"
                  className="activity-start"
                  disabled={!canStart || startingKey === key}
                  onClick={() => void handleStart(activity)}
                >
                  {startLabel}
                </button>
              </article>
            );
          })}
        </div>
      )}
    </section>
  );
}
