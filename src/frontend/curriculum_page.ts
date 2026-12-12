import type { PathScoreActivityIdentity } from "../lib/path_score_verification.ts";
import type { ActivityCard } from "../lib/curriculum.ts";

/** Display totals sum matching path-score rows, capping each row at its recommendation when known. */
export interface RecordedTotals {
  courseMs: number;
  unitMs: number;
  lessonMs: number;
}

export interface CurriculumSnapshot {
  courseId: string;
  unitName: string;
  lessonName: string;
  lessonKey: string;
  deltaTimesSent: number;
  timingError: string | null;
  recordedTotals: RecordedTotals | null;
  activities: ActivityCard[];
}

export type PageReadResult =
  | { kind: "ok"; snapshot: CurriculumSnapshot }
  | { kind: "error"; message: string };

export async function readCurriculumPage(
  countsStorageKey: string,
): Promise<PageReadResult> {
  function firstLine(value: string): string {
    return value.split(/\r?\n/).map((line) => line.trim()).find((line) => line.length > 0) ?? "";
  }

  function recommendedMinutes(value: string): number | null {
    const match = /(?<![\p{L}\d.,])(\d{1,9})(?![\d.,])\s*(?:minutes?|mins?|minutos?|minuti|minuten|分钟|分|분|دقائق?|минут(?:ы|а)?)/iu.exec(value);
    if (match === null) return null;
    const minutes = Number(match[1]);
    return Number.isSafeInteger(minutes) && minutes > 0 ? minutes : null;
  }

  function selectedLessonTab(tabs: HTMLElement[]): HTMLElement | undefined {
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
    const number = wrapper?.querySelector<HTMLElement>('[data-qa="unit_number"]');
    const title = wrapper?.querySelector<HTMLElement>('[data-qa$="Title" i]');
    const numberText = number === null || number === undefined
      ? ""
      : firstLine(number.innerText || number.textContent || "");
    const titleText = title === null || title === undefined
      ? ""
      : firstLine(title.innerText || title.textContent || "");
    if (numberText.length > 0 && titleText.length > 0) return `${numberText} · ${titleText}`;
    return numberText || titleText;
  }

  type Fiber = {
    memoizedProps?: Record<string, unknown> | null;
    child?: Fiber | null;
    sibling?: Fiber | null;
    stateNode?: unknown;
  };
  type PathMetadata = {
    id: string;
    course: string;
    type: string | null;
    timeEstimate: number | null;
  };
  type FiberRead = {
    path: PathMetadata | null;
    store: { getState: () => unknown } | null;
  };

  function isStore(value: unknown): value is { getState: () => unknown } {
    return typeof value === "object" && value !== null &&
      typeof (value as { getState?: unknown }).getState === "function";
  }

  function readPath(props: Record<string, unknown> | null | undefined): PathMetadata | null {
    const rawPath = props?.path;
    if (typeof rawPath !== "object" || rawPath === null) return null;
    const candidate = rawPath as Record<string, unknown>;
    const { id, type, course } = candidate;
    if (typeof id !== "string" || id.length === 0 || typeof course !== "string" || course.length === 0) return null;
    return {
      id,
      course,
      type: typeof type === "string" && type.length > 0 ? type : null,
      timeEstimate: typeof candidate.timeEstimate === "number" &&
          Number.isSafeInteger(candidate.timeEstimate) &&
          candidate.timeEstimate > 0
        ? candidate.timeEstimate
        : null,
    };
  }

  /**
   * Maps each rendered element to the nearest path and store above it in React's committed tree.
   * The fiber attached to a DOM node can be the stale alternate of a reused card, which still
   * carries the previously selected lesson's props, so only the root's current tree is walked.
   */
  function readCurrentFibers(): Map<Element, FiberRead> {
    const roots = new Set<Fiber>();
    for (const element of document.querySelectorAll("*")) {
      const record = element as unknown as Record<string, unknown>;
      const legacy = record._reactRootContainer as { _internalRoot?: { current?: Fiber }; current?: Fiber } | undefined;
      const legacyCurrent = legacy?._internalRoot?.current ?? legacy?.current;
      if (typeof legacyCurrent === "object" && legacyCurrent !== null) roots.add(legacyCurrent);
      for (const key of Object.getOwnPropertyNames(element)) {
        if (!key.startsWith("__reactContainer")) continue;
        const hostRoot = record[key] as { stateNode?: { current?: Fiber } } | null;
        const current = hostRoot?.stateNode?.current;
        if (typeof current === "object" && current !== null) roots.add(current);
      }
    }
    const reads = new Map<Element, FiberRead>();
    for (const root of roots) {
      const stack: { fiber: Fiber; inherited: FiberRead }[] = [{ fiber: root, inherited: { path: null, store: null } }];
      while (stack.length > 0) {
        const { fiber, inherited } = stack.pop()!;
        const props = fiber.memoizedProps;
        const stateNode = fiber.stateNode as { store?: unknown; nodeType?: unknown } | null | undefined;
        let store = inherited.store;
        if (store === null && isStore(props?.store)) store = props.store as FiberRead["store"];
        if (store === null && isStore(stateNode?.store)) store = stateNode.store as FiberRead["store"];
        const own: FiberRead = { path: readPath(props) ?? inherited.path, store };
        if (stateNode?.nodeType === 1) reads.set(stateNode as unknown as Element, own);
        if (fiber.sibling) stack.push({ fiber: fiber.sibling, inherited });
        if (fiber.child) stack.push({ fiber: fiber.child, inherited: own });
      }
    }
    return reads;
  }

  const emptyRead: FiberRead = { path: null, store: null };

  function readCount(lessonKey: string): number {
    try {
      const rawCounts = globalThis.sessionStorage.getItem(countsStorageKey);
      const parsed: unknown = rawCounts ? JSON.parse(rawCounts) : {};
      if (typeof parsed !== "object" || parsed === null) return 0;
      const count = (parsed as Record<string, unknown>)[lessonKey];
      return typeof count === "number" && Number.isSafeInteger(count) && count >= 0 ? count : 0;
    } catch {
      return 0;
    }
  }

  const pageUrl = new URL(globalThis.location.href);
  if (pageUrl.hostname !== "totale.rosettastone.com") {
    return { kind: "error", message: "Open a Rosetta Foundations curriculum page to view activities." };
  }
  const pathParts = pageUrl.pathname.split("/").filter((part) => part.length > 0);
  if (pathParts.some((part) => /^PATH_/iu.test(part))) {
    return { kind: "error", message: "Open the curriculum page to view activities, not an exercise." };
  }

  let courseId = pageUrl.pathname;
  if (pathParts[0] === "course" && pathParts[1] !== undefined) {
    try {
      courseId = decodeURIComponent(pathParts[1]);
    } catch {
      return { kind: "error", message: "Open a Rosetta Foundations curriculum page to view activities." };
    }
  }

  const lessonTabs = Array.from(document.querySelectorAll<HTMLElement>('[data-qa^="lesson-number-"]'));
  const selected = selectedLessonTab(lessonTabs);
  if (selected === undefined) {
    return { kind: "error", message: "No selected lesson was found on this curriculum page." };
  }
  const lessonName = firstLine(selected.innerText || selected.textContent || "");
  const unitName = unitLabel(selected);
  if (lessonName.length === 0 || unitName.length === 0) {
    return { kind: "error", message: "The current unit or lesson could not be identified. Refresh and try again." };
  }

  const lessonKey = `curriculum_lesson:${JSON.stringify([courseId, unitName, lessonName])}`;
  const deltaTimesSent = readCount(lessonKey);
  const cards = Array.from(document.querySelectorAll<HTMLElement>('[data-qa="path-badge"]'));
  const currentFibers = readCurrentFibers();
  const fiberReads = cards.map((card) => currentFibers.get(card) ?? emptyRead);
  const cardTexts = cards.map((card) => card.innerText || card.textContent || "");
  const cardTitles = cardTexts.map((text) => firstLine(text));
  const cardRecommendations = cardTexts.map((text, index) =>
    recommendedMinutes(text) ?? fiberReads[index].path?.timeEstimate ?? null
  );
  const cardSignature = fiberReads.map((read) => read.path?.id ?? null);

  function currentSignature(): { unitName: string; lessonName: string; cardIds: (string | null)[] } {
    const currentTabs = Array.from(document.querySelectorAll<HTMLElement>('[data-qa^="lesson-number-"]'));
    const currentSelected = selectedLessonTab(currentTabs);
    const currentCards = Array.from(document.querySelectorAll<HTMLElement>('[data-qa="path-badge"]'));
    const fibers = readCurrentFibers();
    return {
      unitName: currentSelected === undefined ? "" : unitLabel(currentSelected),
      lessonName: currentSelected === undefined
        ? ""
        : firstLine(currentSelected.innerText || currentSelected.textContent || ""),
      cardIds: currentCards.map((card) => fibers.get(card)?.path?.id ?? null),
    };
  }

  let timingError: string | null = null;
  const recordedTimes: (number | null)[] = cards.map(() => null);
  const recordedStatuses: ("recorded" | "not-recorded" | "unavailable")[] = cards.map(() => "unavailable");
  let recordedTotals: RecordedTotals | null = null;

  const store = fiberReads.find((read) => read.store !== null)?.store ?? null;
  let state: unknown = null;
  if (store !== null) {
    try {
      state = store.getState();
    } catch {
      timingError = "Recorded time is unavailable because course state could not be read.";
    }
  } else {
    timingError = "Recorded time is unavailable because course state could not be found.";
  }

  const identities: (PathScoreActivityIdentity | null)[] = cards.map(() => null);
  const activityIds: (string | null)[] = fiberReads.map((read) => {
    const match = read.path?.id.match(/^PATH_(\d+)$/iu);
    return match?.[1] ?? null;
  });
  const visibleCourses = new Set<string>();
  const stateRecord = typeof state === "object" && state !== null ? state as Record<string, unknown> : null;
  const tracking = (stateRecord?.app as Record<string, unknown> | undefined)?.core as Record<string, unknown> | undefined;
  const trackingService = tracking?.trackingService as Record<string, unknown> | undefined;
  const trackingUrl = trackingService?.url;
  const userId = trackingService?.userId;
  const accessKey = trackingService?.accessKey;
  if (typeof trackingUrl !== "string" || typeof userId !== "string" || typeof accessKey !== "string") {
    if (timingError === null) timingError = "Recorded time is unavailable because tracking credentials were not found.";
  }

  const courseDataRoot = (stateRecord?.courseData as Record<string, unknown> | undefined)?.courseData;
  const courseData = typeof courseDataRoot === "object" && courseDataRoot !== null
    ? courseDataRoot as Record<string, unknown>
    : null;
  const validId = (value: string): boolean => /^[A-Za-z0-9._~-]+$/u.test(value);
  const validTrackingUrl = typeof trackingUrl === "string" && (() => {
    try {
      const parsed = new URL(trackingUrl);
      return parsed.protocol === "https:" &&
        parsed.hostname === "tracking.rosettastone.com" &&
        (parsed.port === "" || parsed.port === "443");
    } catch {
      return false;
    }
  })();
  const validUserId = typeof userId === "string" && validId(userId);
  const validAccessKey = typeof accessKey === "string" &&
    accessKey.length > 0 &&
    !/[\r\n]/u.test(accessKey);
  if (timingError === null && (!validTrackingUrl || !validUserId || !validAccessKey)) {
    timingError = "Recorded time is unavailable because tracking credentials were invalid.";
  }

  function indexValue(value: unknown): string | null {
    if (typeof value === "number" && Number.isSafeInteger(value) && value >= 0) return String(value);
    if (typeof value === "string" && /^\d+$/u.test(value)) return value;
    return null;
  }

  if (courseData === null && timingError === null) {
    timingError = "Recorded time is unavailable because course state could not be read.";
  }
  if (timingError === null && fiberReads.some((read) => read.path === null)) {
    timingError = "Recorded time is unavailable because activity metadata could not be found.";
  }
  type CanonicalPath = {
    unitIndex: string;
    lessonIndex: string;
    type: string;
  };
  const canonicalById = new Map<string, CanonicalPath>();
  const canonicalByIdAndType = new Map<string, CanonicalPath>();
  const recommendations = new Map<string, number>();

  if (timingError === null && courseData !== null) {
    for (const read of fiberReads) {
      if (read.path !== null) visibleCourses.add(read.path.course);
    }

    for (const visibleCourse of visibleCourses) {
      const course = courseData[visibleCourse] as Record<string, unknown> | undefined;
      const units = Array.isArray(course?.unit) ? course.unit : [];
      for (const unit of units) {
        const unitRecord = typeof unit === "object" && unit !== null ? unit as Record<string, unknown> : null;
        const unitIndex = indexValue(unitRecord?.index);
        if (unitIndex === null) continue;
        const lessons = Array.isArray(unitRecord?.lesson) ? unitRecord.lesson : [];
        for (const lesson of lessons) {
          const lessonRecord = typeof lesson === "object" && lesson !== null ? lesson as Record<string, unknown> : null;
          const lessonIndex = indexValue(lessonRecord?.index);
          if (lessonIndex === null) continue;
          const paths = Array.isArray(lessonRecord?.path) ? lessonRecord.path : [];
          for (const canonicalPath of paths) {
            const canonical = typeof canonicalPath === "object" && canonicalPath !== null
              ? canonicalPath as Record<string, unknown>
              : null;
            const canonicalType = canonical?.type;
            if (typeof canonicalType !== "string") continue;

            const recommendation = canonical?.timeEstimate;
            if (
              typeof recommendation === "number" &&
              Number.isSafeInteger(recommendation) &&
              recommendation > 0
            ) {
              const key = JSON.stringify([visibleCourse, unitIndex, lessonIndex, canonicalType]);
              if (!recommendations.has(key)) recommendations.set(key, recommendation);
            }

            if (typeof canonical?.id !== "string") continue;
            const metadata: CanonicalPath = { unitIndex, lessonIndex, type: canonicalType };
            const idKey = JSON.stringify([visibleCourse, canonical.id]);
            if (!canonicalById.has(idKey)) canonicalById.set(idKey, metadata);
            const typedKey = JSON.stringify([visibleCourse, canonical.id, canonicalType]);
            if (!canonicalByIdAndType.has(typedKey)) canonicalByIdAndType.set(typedKey, metadata);
          }
        }
      }
    }

    for (let index = 0; index < fiberReads.length; index++) {
      const path = fiberReads[index].path;
      if (path === null) continue;
      const metadata = path.type === null
        ? canonicalById.get(JSON.stringify([path.course, path.id]))
        : canonicalByIdAndType.get(JSON.stringify([path.course, path.id, path.type]));
      if (metadata === undefined) {
        timingError = "Recorded time is unavailable because activity metadata could not be matched.";
        continue;
      }
      identities[index] = {
        course: path.course,
        unit_index: metadata.unitIndex,
        lesson_index: metadata.lessonIndex,
        path_type: metadata.type,
        occurrence: "1",
      };
    }

    for (let index = 0; index < identities.length; index++) {
      const identity = identities[index];
      const recommendation = cardRecommendations[index];
      if (identity === null || recommendation === null) continue;
      recommendations.set(
        JSON.stringify([identity.course, identity.unit_index, identity.lesson_index, identity.path_type]),
        recommendation,
      );
    }
  }

  const identityCourses = new Set(identities.flatMap((identity) => identity === null ? [] : [identity.course]));
  for (const course of visibleCourses) identityCourses.add(course);
  if (timingError === null && store !== null && identityCourses.size > 0) {
    function parseRows(xml: string): Map<string, number> | null {
      try {
        const doc = new DOMParser().parseFromString(xml, "application/xml");
        const root = doc.documentElement;
        if (root === null || root.localName.toLowerCase() !== "path_scores") return null;
        const rows = Array.from(root.getElementsByTagName("path_score"));
        const values = new Map<string, number>();
        for (const row of rows) {
          const childValue = (name: string): string | null => {
            for (const child of row.children) {
              if (child.localName.toLowerCase() !== name) continue;
              const value = child.textContent?.trim() ?? "";
              return value.length > 0 ? value : null;
            }
            return null;
          };
          const tuple = ["course", "unit_index", "lesson_index", "path_type", "occurrence"].map(childValue);
          const total = childValue("total_time");
          if (tuple.some((value) => value === null) || total === null || !/^\d+$/u.test(total)) return null;
          const [rowCourse, rowUnit, rowLesson, rowType, rowOccurrence] = tuple as string[];
          const parsedTotal = Number(total);
          if (!Number.isSafeInteger(parsedTotal) || parsedTotal < 0) return null;
          const key = JSON.stringify([rowCourse, rowUnit, rowLesson, rowType, rowOccurrence]);
          if (values.has(key)) return null;
          values.set(key, parsedTotal);
        }
        return values;
      } catch {
        return null;
      }
    }

    const allRows = new Map<string, number>();
    for (const visibleCourse of identityCourses) {
      if (!validId(visibleCourse)) {
        timingError = "Recorded time is unavailable because the course identifier was invalid.";
        break;
      }
      try {
        const endpoint = new URL(`users/${encodeURIComponent(userId as string)}/path_scores`, trackingUrl as string);
        endpoint.searchParams.set("course", visibleCourse);
        endpoint.searchParams.set("_method", "GET");
        const response = await fetch(endpoint, {
          method: "GET",
          headers: {
            "content-type": "text/xml",
            "X-ROSETTASTONE-PROTOCOL-VERSION": "8",
            "X-ROSETTASTONE-SESSION-TOKEN": accessKey as string,
          },
          cache: "no-store",
        });
        if (!response.ok) {
          timingError = "Recorded time is unavailable because the tracking service returned an error.";
          break;
        }
        const rows = parseRows(await response.text());
        if (rows === null) {
          timingError = "Recorded time is unavailable because the tracking response was invalid.";
          break;
        }
        for (const [key, total] of rows) allRows.set(key, total);
      } catch {
        timingError = "Recorded time is unavailable because the tracking service could not be reached.";
        break;
      }
    }

    if (timingError === null) {
      for (let index = 0; index < identities.length; index++) {
        const identity = identities[index];
        if (identity === null) continue;
        const key = JSON.stringify([identity.course, identity.unit_index, identity.lesson_index, identity.path_type, identity.occurrence]);
        if (allRows.has(key)) {
          recordedTimes[index] = allRows.get(key) ?? null;
          recordedStatuses[index] = "recorded";
        } else {
          recordedStatuses[index] = "not-recorded";
        }
      }
      // Rosetta's displayed lessons can borrow activities from other tracking lessons, so the lesson
      // total sums exactly the cards shown, while unit and course totals sum every stored row.
      const visible = identities.filter((identity) => identity !== null);
      if (visible.length > 0) {
        const courses = new Set(visible.map((identity) => identity.course));
        const units = new Set(visible.map((identity) => JSON.stringify([identity.course, identity.unit_index])));
        const shown = new Set(visible.map((identity) =>
          JSON.stringify([identity.course, identity.unit_index, identity.lesson_index, identity.path_type, identity.occurrence])
        ));
        const totals: RecordedTotals = { courseMs: 0, unitMs: 0, lessonMs: 0 };
        for (const [key, total] of allRows) {
          const [rowCourse, rowUnit, rowLesson, rowType] = JSON.parse(key) as string[];
          if (!courses.has(rowCourse)) continue;
          const recommendation = recommendations.get(JSON.stringify([rowCourse, rowUnit, rowLesson, rowType]));
          const displayTotal = recommendation === undefined ? total : Math.min(total, recommendation * 60_000);
          totals.courseMs += displayTotal;
          if (!units.has(JSON.stringify([rowCourse, rowUnit]))) continue;
          totals.unitMs += displayTotal;
          if (shown.has(key)) totals.lessonMs += displayTotal;
        }
        recordedTotals = totals;
      }
    }
  }

  if (timingError !== null) {
    for (let index = 0; index < recordedStatuses.length; index++) recordedStatuses[index] = "unavailable";
  }

  const current = currentSignature();
  if (current.unitName !== unitName || current.lessonName !== lessonName ||
    current.cardIds.length !== cardSignature.length ||
    current.cardIds.some((id, index) => id !== cardSignature[index])) {
    return { kind: "error", message: "The curriculum changed. Refresh the activity list and try again." };
  }

  const activities = cards.map((card, index): ActivityCard => {
    const text = cardTexts[index];
    const button = card.querySelector<HTMLButtonElement>("button") ?? card.querySelector<HTMLElement>('[role="button"]');
    const disabled = button !== null && (button instanceof HTMLButtonElement
      ? button.disabled
      : button.getAttribute("aria-disabled") === "true");
    const recommended = cardRecommendations[index];
    return {
      courseId,
      unitName,
      lessonName,
      index,
      title: cardTitles[index] || `Activity ${index + 1}`,
      activityId: activityIds[index],
      trackingIdentity: identities[index],
      recommendedMinutes: recommended,
      available: button !== null && !disabled,
      recordedTimeMs: recordedTimes[index],
      recordedTimeStatus: recordedStatuses[index],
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
      timingError,
      recordedTotals,
      activities,
    },
  };
}
