import React, { JSX, useEffect, useRef, useState } from "react";
import { getTab } from "../../lib/product.ts";
import {
  ActivityCard,
  createActivityKey,
  CurriculumEstimatesStorageKey,
  ManualMinutesMax,
  ManualMinutesMin,
  isValidManualMinutes,
} from "../../lib/curriculum.ts";

interface CurriculumSnapshot {
  courseId: string;
  unitName: string;
  lessonName: string;
  activities: ActivityCard[];
}

type PageReadResult =
  | { kind: "ok"; snapshot: CurriculumSnapshot }
  | { kind: "error"; message: string };

type StartResult = "started" | "stale" | "unavailable" | "not-curriculum";

interface StoredEstimates {
  [key: string]: number;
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

async function readEstimates(): Promise<StoredEstimates> {
  const result = await browser.storage.session.get(CurriculumEstimatesStorageKey);
  return readStoredEstimates(result[CurriculumEstimatesStorageKey]);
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
      func: (): PageReadResult => {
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
          snapshot: { courseId, unitName, lessonName, activities },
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

async function startActivity(activity: ActivityCard): Promise<StartResult> {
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
      args: [
        activity.courseId,
        activity.unitName,
        activity.lessonName,
        activity.index,
        activity.title,
      ],
      func: (
        expectedCourseId: string,
        expectedUnitName: string,
        expectedLessonName: string,
        expectedIndex: number,
        expectedTitle: string,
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

        button.click();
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
  const [estimates, setEstimates] = useState<Record<string, string>>({});
  const [error, setError] = useState<string | null>(null);
  const [status, setStatus] = useState<string | null>(null);
  const [isLoading, setIsLoading] = useState<boolean>(false);
  const [startingKey, setStartingKey] = useState<string | null>(null);
  const requestId = useRef<number>(0);
  const estimateValues = useRef<StoredEstimates>({});
  const storageWrites = useRef<Promise<void>>(Promise.resolve());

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
      setIsLoading(false);
      setError(result.message);
      return;
    }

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
    const manualText = estimates[key] ?? "";
    if (
      !activity.available ||
      (activity.recommendedMinutes === null && !isValidManualMinutes(manualText))
    ) {
      return;
    }

    setStartingKey(key);
    setError(null);
    setStatus(null);
    const result = await startActivity(activity);
    setStartingKey(null);
    if (result === "started") {
      setStatus(`Started “${activity.title}”.`);
      return;
    }
    if (result === "unavailable") {
      setError("This activity is no longer available. Refresh the catalog and try again.");
      return;
    }
    setError("This activity is stale. Refresh the catalog and try again.");
  }

  return (
    <section className="curriculum-panel">
      <header className="curriculum-header">
        <h2>Rosetta Foundations activities</h2>
        <button type="button" onClick={() => void refreshCatalog()} disabled={isLoading}>
          {isLoading ? "Refreshing…" : "Refresh"}
        </button>
      </header>
      <p className="curriculum-status">
        Recommended times and manual estimates are display-only; tracking requests are not changed.
      </p>
      {snapshot !== null && (
        <p className="curriculum-status">
          Showing only the currently selected unit and lesson: {snapshot.unitName} · {snapshot.lessonName}.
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
            const canStart = activity.available &&
              (activity.recommendedMinutes !== null || isValidManualMinutes(estimate));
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
