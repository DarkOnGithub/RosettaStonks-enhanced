import React, { JSX, useEffect, useRef, useState } from "react";
import { getTab } from "../../lib/product.ts";
import { foundationsCourseRequestKey } from "../../lib/env.ts";
import {
  type ActivityCard,
  type ActivityTargetPlan,
  createActivityKey,
  createActivityTargetPlan,
  createAutomationTargetPlan,
  createLessonKey,
  CurriculumEstimatesStorageKey,
  formatRecordedTime,
  isActivityTargetPlanWithinLimit,
  ManualMinutesMax,
  ManualMinutesMin,
  isValidManualMinutes,
} from "../../lib/curriculum.ts";
import {
  PathScoreHookVersion,
  PathScoreHookVersionKey,
  PathScoreLessonCountsStorageKey,
  PathScoreCurrentLessonStorageKey,
  PathScorePayloadEnabledStorageKey,
  PathScorePayloadSettingStorageKey,
  PathScorePendingTargetStorageKey,
  PathScoreToggleEvent,
  type PathScoreTimingTarget,
} from "../../lib/path_score.ts";
import {
  AutomationHookKey, AutomationLeaseStorageKey, AutomationPendingTargetStorageKey,
  AutomationPrepareEvent, AutomationSettingStorageKey, ValidationLeaseStorageKey, type AutomationTarget,
} from "../../lib/activity_automation.ts";
import {
  AutomationQueueErrorStorageKey,
  AutomationQueueSelectionStorageKey,
  AutomationQueueStorageKey,
  normalizeAutomationQueueSelection,
  updateAutomationQueueSelection,
  type AutomationQueueItem,
  type AutomationQueueSelectionEntry,
} from "../../lib/automation_queue.ts";
import { setActivityMode, type ActivityMode } from "../activity_mode.ts";
import { PathScoreMaxAdditionalTimeMsPerIntent } from "../../lib/path_score_time.ts";
import { queuedWaitMs } from "../../lib/automation_progress.ts";
import { prepareActivityPage, type PrepareActivityPageInput, type PrepareActivityPageResult } from "../activity_page.ts";
import { readCurriculumPage, type CurriculumSnapshot, type PageReadResult } from "../curriculum_page.ts";
type PrepareResult = PrepareActivityPageResult | "request-unavailable";
type StartQueuePageResult = { ok: true } | { ok: false; error: string };
type StoredEstimates = Record<string, number>;
type PreviousLessonProgress = {
  lessonKey: string;
  activityId: string;
  unitName: string;
  lessonName: string;
  previousActivityTitle: string | null;
  targetTotalTimeMs: number | null;
};

const MaximumIntentAdditionMs = PathScoreMaxAdditionalTimeMsPerIntent;

function activityContextKey(tabId: number): string {
  return `${PathScoreCurrentLessonStorageKey}:${tabId}`;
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
    if (typeof rawValue === "number" && Number.isSafeInteger(rawValue)) estimates[key] = rawValue;
  }
  return estimates;
}

function activityEstimate(activity: ActivityCard, estimates: Record<string, string>): number | null {
  const key = createActivityKey(activity.courseId, activity.unitName, activity.lessonName, activity.index, activity.title);
  const override = estimates[key];
  if (override !== undefined && override.trim().length > 0) {
    return isValidManualMinutes(override) ? Number(override.trim()) : null;
  }
  return activity.recommendedMinutes;
}

function activityEstimateText(activity: ActivityCard, estimates: Record<string, string>): string {
  const key = createActivityKey(activity.courseId, activity.unitName, activity.lessonName, activity.index, activity.title);
  return estimates[key] ?? (activity.recommendedMinutes === null ? "" : String(activity.recommendedMinutes));
}

async function readEstimates(): Promise<StoredEstimates> {
  const result = await browser.storage.session.get(CurriculumEstimatesStorageKey);
  return readStoredEstimates(result[CurriculumEstimatesStorageKey]);
}

async function readLastLessonProgress(): Promise<PreviousLessonProgress | null> {
  try {
    const tab = await getTab();
    if (typeof tab.id !== "number" || typeof tab.url !== "string") return null;
    const activityId = /(?:^|\/)PATH_([A-Za-z0-9_-]+)(?:\/|$)/i.exec(new URL(tab.url).pathname)?.[1];
    if (activityId === undefined) return null;
    const key = activityContextKey(tab.id);
    const stored = await browser.storage.session.get(key);
    const rawContext = stored[key];
    if (typeof rawContext !== "object" || rawContext === null) return null;
    const context = rawContext as Partial<PreviousLessonProgress>;
    if (typeof context.lessonKey !== "string" || typeof context.unitName !== "string" || typeof context.lessonName !== "string") return null;
    if (context.activityId !== activityId) return null;
    return {
      lessonKey: context.lessonKey,
      activityId,
      unitName: context.unitName,
      lessonName: context.lessonName,
      previousActivityTitle: typeof context.previousActivityTitle === "string"
        ? context.previousActivityTitle
        : null,
      targetTotalTimeMs: typeof context.targetTotalTimeMs === "number" &&
          Number.isSafeInteger(context.targetTotalTimeMs) &&
          context.targetTotalTimeMs > 0
        ? context.targetTotalTimeMs
        : null,
    };
  } catch {
    return null;
  }
}

async function scanCurrentTab(expectedTabId?: number): Promise<PageReadResult> {
  try {
    const tab = await getTab();
    if (typeof tab.id !== "number") return { kind: "error", message: "Open a Rosetta Foundations curriculum page to view activities." };
    if (expectedTabId !== undefined && tab.id !== expectedTabId) return { kind: "error", message: "The active tab changed. Reopen the popup on the intended activity." };
    const execution = await browser.scripting.executeScript({
      target: { tabId: tab.id },
      world: "MAIN",
      args: [PathScoreLessonCountsStorageKey],
      func: readCurriculumPage,
    });
    return execution[0]?.result as PageReadResult ?? {
      kind: "error",
      message: "The current page could not be read. Refresh and try again.",
    };
  } catch (error) {
    return { kind: "error", message: asErrorMessage(error, "The current page could not be read. Refresh and try again.") };
  }
}
async function prepareActivity(
  activity: ActivityCard,
  payloadTarget: PathScoreTimingTarget | null,
  automationTarget: AutomationTarget | null,
  automationQueue: AutomationQueueItem[],
  tabId: number,
): Promise<PrepareResult> {
  try {
    await browser.storage.session.remove(foundationsCourseRequestKey(tabId));
  } catch {
    return "request-unavailable";
  }
  try {
    const execution = await browser.scripting.executeScript({
      target: { tabId },
      world: "MAIN",
      args: [JSON.stringify({
        expectedCourseId: activity.courseId,
        expectedUnitName: activity.unitName,
        expectedLessonName: activity.lessonName,
        expectedIndex: activity.index,
        expectedTitle: activity.title,
        expectedActivityId: activity.activityId,
        expectedIdentity: activity.trackingIdentity,
        shouldEnablePayload: payloadTarget !== null,
        timingTarget: payloadTarget,
        automationTarget,
        automationQueue: JSON.stringify(automationQueue),
        automationPendingTargetStorageKey: AutomationPendingTargetStorageKey,
        automationQueueStorageKey: AutomationQueueStorageKey,
        automationQueueErrorStorageKey: AutomationQueueErrorStorageKey,
        automationHookKey: AutomationHookKey,
        automationPrepareEvent: AutomationPrepareEvent,
        validationLeaseStorageKey: ValidationLeaseStorageKey,
        enabledStorageKey: PathScorePayloadEnabledStorageKey,
        pendingTargetStorageKey: PathScorePendingTargetStorageKey,
        automationLeaseStorageKey: AutomationLeaseStorageKey,
        toggleEventName: PathScoreToggleEvent,
        hookVersionKey: PathScoreHookVersionKey,
        hookVersion: PathScoreHookVersion,
      } satisfies PrepareActivityPageInput)],
      func: prepareActivityPage,
    });
    return (execution[0]?.result as PrepareResult | undefined) ?? "stale";
  } catch {
    return "stale";
  }
}
function planActivity(activity: ActivityCard, minutes: number, automationEnabled: boolean): ActivityTargetPlan | null {
  return automationEnabled
    ? createAutomationTargetPlan(minutes, activity.recordedTimeMs, activity.recordedTimeStatus)
    : createActivityTargetPlan(minutes, activity.recordedTimeMs, activity.recordedTimeStatus);
}
function canPrepareTarget(
  activity: ActivityCard,
  plan: ActivityTargetPlan | null,
  payloadEnabled: boolean,
  automationEnabled: boolean,
): boolean {
  if (plan === null) return false;
  if (automationEnabled) return activity.activityId !== null && activity.trackingIdentity !== null;
  if (!payloadEnabled) return true;
  return activity.activityId !== null &&
    activity.trackingIdentity !== null &&
    isActivityTargetPlanWithinLimit(plan, MaximumIntentAdditionMs);
}

function createQueueItem(activity: ActivityCard, estimates: Record<string, string>): AutomationQueueItem | null {
  if (!activity.available) return null;
  const minutes = activityEstimate(activity, estimates);
  const plan = minutes === null ? null : planActivity(activity, minutes, true);
  if (!canPrepareTarget(activity, plan, false, true) || activity.activityId === null || activity.trackingIdentity === null || plan === null) {
    return null;
  }
  return {
    activityId: activity.activityId,
    title: activity.title,
    identity: activity.trackingIdentity,
    targetTotalTimeMs: plan.targetTotalTimeMs,
    expectedWaitMs: plan.plannedArtificialAdditionMs ?? undefined,
  };
}


interface Props {
  automationActive: boolean;
}

export default function CurriculumPanel({ automationActive }: Props): JSX.Element {
  const [snapshot, setSnapshot] = useState<CurriculumSnapshot | null>(null);
  const [previousLessonProgress, setPreviousLessonProgress] = useState<PreviousLessonProgress | null>(null);
  const [estimates, setEstimates] = useState<Record<string, string>>({});
  const [queueSelection, setQueueSelection] = useState<AutomationQueueSelectionEntry[]>([]);
  const [error, setError] = useState<string | null>(null);
  const [status, setStatus] = useState<string | null>(null);
  const [isLoading, setIsLoading] = useState(false);
  const [preparingKey, setPreparingKey] = useState<string | null>(null);
  const [isStartingQueue, setIsStartingQueue] = useState(false);
  const [activityMode, setActivityModeState] = useState<ActivityMode>("off");
  const payloadModificationEnabled = activityMode === "top-up";
  const automationEnabled = activityMode === "automation";
  const [payloadSettingsLoading, setPayloadSettingsLoading] = useState(true);
  const [isChangingPayloadSetting, setIsChangingPayloadSetting] = useState(false);
  const requestId = useRef(0);
  const estimateValues = useRef<StoredEstimates>({});
  const storageWrites = useRef<Promise<void>>(Promise.resolve());
  const queueSelectionRef = useRef<AutomationQueueSelectionEntry[]>([]);
  const queueSelectionWrites = useRef<Promise<void>>(Promise.resolve());

  function replaceQueueSelection(selection: AutomationQueueSelectionEntry[]): void {
    queueSelectionRef.current = selection;
    setQueueSelection(selection);
  }

  function persistQueueSelection(selection: AutomationQueueSelectionEntry[]): void {
    replaceQueueSelection(selection);
    const write = queueSelectionWrites.current.then(async () => {
      await browser.storage.session.set({ [AutomationQueueSelectionStorageKey]: selection });
    });
    queueSelectionWrites.current = write.catch(() => setError("Could not save the activity queue to session storage."));
  }

  async function clearQueueSelection(): Promise<void> {
    const write = queueSelectionWrites.current.then(async () => {
      await browser.storage.session.set({ [AutomationQueueSelectionStorageKey]: [] });
    });
    queueSelectionWrites.current = write.catch(() => setError("Could not clear the stored activity queue."));
    await write;
    replaceQueueSelection([]);
  }

  async function loadPayloadSetting(): Promise<void> {
    try {
      const stored = await browser.storage.session.get([
        PathScorePayloadSettingStorageKey,
        AutomationSettingStorageKey,
        AutomationQueueSelectionStorageKey,
      ]);
      const automationEnabled = stored[AutomationSettingStorageKey] === true;
      const payloadModificationEnabled = stored[PathScorePayloadSettingStorageKey] === true;
      const rawSelection = stored[AutomationQueueSelectionStorageKey];
      const validSelection = normalizeAutomationQueueSelection(rawSelection);
      replaceQueueSelection(automationEnabled ? validSelection : []);
      if (automationEnabled) setActivityModeState("automation");
      else if (payloadModificationEnabled) setActivityModeState("top-up");
      else setActivityModeState("off");
      const queueNeedsCleaning = rawSelection !== undefined && (
        automationEnabled
          ? !Array.isArray(rawSelection) || validSelection.length !== rawSelection.length
          : !Array.isArray(rawSelection) || rawSelection.length > 0
      );
      if (queueNeedsCleaning) {
        await browser.storage.session.set({
          [AutomationQueueSelectionStorageKey]: automationEnabled ? validSelection : [],
        });
      }
    } catch {
      setError("Could not read the activity mode or stored activity queue.");
    } finally {
      setPayloadSettingsLoading(false);
    }
  }
  async function handleModeToggle(mode: Exclude<ActivityMode, "off">): Promise<void> {
    if (automationActive || isChangingPayloadSetting || preparingKey !== null || isStartingQueue) return;
    const currentlyEnabled = mode === "top-up" ? payloadModificationEnabled : automationEnabled;
    setIsChangingPayloadSetting(true);
    setStatus(null);
    try {
      const tab = await getTab();
      if (typeof tab.id !== "number") throw new Error("Open the Foundations page before changing modes.");
      const nextMode = currentlyEnabled ? "off" : mode;
      await setActivityMode(tab.id, nextMode);
      setActivityModeState(nextMode);
      if (nextMode !== "automation") replaceQueueSelection([]);
    } catch (cause) {
      setError(asErrorMessage(cause, "Could not save the activity mode."));
    } finally { setIsChangingPayloadSetting(false); }
  }


  async function refreshCatalog(): Promise<void> {
    const currentRequest = requestId.current + 1;
    requestId.current = currentRequest;
    setIsLoading(true); setError(null); setStatus(null);
    const result = await scanCurrentTab();
    if (requestId.current !== currentRequest) return;
    if (result.kind === "error") {
      setSnapshot(null);
      const progress = await readLastLessonProgress();
      if (requestId.current !== currentRequest) return;
      setPreviousLessonProgress(progress); setIsLoading(false);
      if (progress === null || !result.message.includes("not an exercise")) setError(result.message);
      return;
    }
    setPreviousLessonProgress(null); setSnapshot(result.snapshot);
    try {
      const stored = await readEstimates();
      if (requestId.current !== currentRequest) return;
      estimateValues.current = stored;
      const values: Record<string, string> = {};
      for (const activity of result.snapshot.activities) {
        const key = createActivityKey(activity.courseId, activity.unitName, activity.lessonName, activity.index, activity.title);
        if (stored[key] !== undefined) values[key] = String(stored[key]);
      }
      setEstimates(values);
    } catch { setError("Could not read saved activity estimates from session storage."); }
    finally { setIsLoading(false); }
  }

  useEffect(() => { void refreshCatalog(); void loadPayloadSetting(); }, []);

  useEffect(() => {
    const onStorageChanged = (changes: Record<string, { newValue?: unknown }>, areaName: string): void => {
      if (areaName !== "session") return;
      if (changes[PathScorePayloadSettingStorageKey] !== undefined || changes[AutomationSettingStorageKey] !== undefined) {
        void loadPayloadSetting();
      }
      if (changes[AutomationQueueSelectionStorageKey] !== undefined) {
        replaceQueueSelection(normalizeAutomationQueueSelection(changes[AutomationQueueSelectionStorageKey]?.newValue));
      }
      if (changes[PathScorePayloadSettingStorageKey]?.newValue === undefined && changes[AutomationSettingStorageKey]?.newValue === undefined &&
        (changes[PathScorePayloadSettingStorageKey] !== undefined || changes[AutomationSettingStorageKey] !== undefined)) {
        void getTab().then((tab) => typeof tab.id === "number" ? setActivityMode(tab.id, "off") : undefined)
          .catch(() => setError("Could not clear the page's prepared mode."));
      }
    };
    browser.storage.onChanged.addListener(onStorageChanged);
    return () => browser.storage.onChanged.removeListener(onStorageChanged);
  }, []);

  function saveEstimate(key: string, text: string): void {
    const next = { ...estimateValues.current };
    if (isValidManualMinutes(text)) next[key] = Number(text.trim()); else delete next[key];
    estimateValues.current = next;
    storageWrites.current = storageWrites.current.then(async () => {
      await browser.storage.session.set({ [CurriculumEstimatesStorageKey]: next });
    }).catch(() => setError("Could not save activity estimates to session storage."));
  }
  function toggleQueueItem(activity: ActivityCard, key: string, selected: boolean): void {
    let entry: AutomationQueueSelectionEntry | null = null;
    if (selected) {
      const item = createQueueItem(activity, estimates);
      if (item === null) {
        setError("This activity is no longer available to add to the queue.");
        return;
      }
      entry = {
        key,
        lessonLabel: `${activity.unitName} · ${activity.lessonName}`,
        item,
      };
    }
    const selection = updateAutomationQueueSelection(queueSelectionRef.current, key, entry, selected);
    persistQueueSelection(selection);
  }
  async function handleClearQueue(): Promise<void> {
    if (automationActive || preparingKey !== null || isStartingQueue || payloadSettingsLoading || isChangingPayloadSetting) return;
    try {
      await clearQueueSelection();
    } catch {
      setError("Could not clear the stored activity queue.");
    }
  }

  async function handlePrepare(activity: ActivityCard): Promise<void> {
    if (automationActive || preparingKey !== null || isStartingQueue || payloadSettingsLoading || isChangingPayloadSetting || !activity.available) return;
    const preparingActivityKey = createActivityKey(activity.courseId, activity.unitName, activity.lessonName, activity.index, activity.title);
    setPreparingKey(preparingActivityKey);
    setError(null);
    setStatus(null);
    try {
      const tab = await getTab();
      if (typeof tab.id !== "number") {
        setError("Open the Foundations activity list before preparing an activity.");
        return;
      }
      const freshResult = await scanCurrentTab(tab.id);
      if (freshResult.kind === "error") {
        setError("Refresh the curriculum page before preparing this activity.");
        return;
      }
      const freshActivity = freshResult.snapshot.activities.find((candidate) =>
        candidate.index === activity.index &&
        candidate.title === activity.title &&
        candidate.activityId === activity.activityId
      );
      if (freshActivity === undefined) {
        setError("The selected activity changed. Refresh and try again.");
        return;
      }
      activity = freshActivity;
      setSnapshot(freshResult.snapshot);
      const minutes = activityEstimate(activity, estimates);
      const plan = minutes === null
        ? null
        : planActivity(activity, minutes, automationEnabled);
      if (minutes === null) {
        setError("Enter a valid target for this activity.");
        return;
      }
      if (plan === null) {
        setError("Recorded time is unavailable for this activity. Refresh before preparing it.");
        return;
      }
      if (!canPrepareTarget(activity, plan, payloadModificationEnabled, automationEnabled)) {
        if (automationEnabled) {
          setError("Auto-completion needs an exact activity identity. Refresh the curriculum page and try again.");
          return;
        }
        if (activity.activityId === null || activity.trackingIdentity === null) {
          setError("This activity has no canonical identity. Refresh the curriculum page before preparing a top-up.");
        } else {
          setError(`The remaining addition exceeds the ${MaximumIntentAdditionMs / 60_000}-minute preparation limit. Choose a smaller cumulative target.`);
        }
        return;
      }
      const automationQueue = automationEnabled
        ? queueSelectionRef.current
          .filter((entry) => entry.key !== preparingActivityKey)
          .map((entry) => entry.item)
        : [];
      let payloadTarget: PathScoreTimingTarget | null = null;
      if (
        activityMode === "top-up" &&
        plan.plannedArtificialAdditionMs !== 0
      ) {
        payloadTarget = {
          lessonKey: createLessonKey(activity.courseId, activity.unitName, activity.lessonName),
          activityId: activity.activityId as string,
          identity: activity.trackingIdentity as NonNullable<ActivityCard["trackingIdentity"]>,
          targetTotalTimeMs: plan.targetTotalTimeMs,
          intentId: crypto.randomUUID(),
          expiresAt: Date.now() + 15 * 60_000,
        };
      }
      const automationTarget: AutomationTarget | null = automationEnabled
        ? {
          activityId: activity.activityId!,
          identity: activity.trackingIdentity!,
          targetTotalTimeMs: plan.targetTotalTimeMs,
          intentId: crypto.randomUUID(),
          expiresAt: Date.now() + 15 * 60_000,
        }
        : null;
      const result = await prepareActivity(activity, payloadTarget, automationTarget, automationQueue, tab.id);
      if (result !== "prepared") {
        if (typeof result === "object") setError(result.error);
        else if (result === "request-unavailable") setError("Could not clear the previous activity request. Refresh and prepare again.");
        else if (result === "automation-running") setError("Activity automation is using this tab. Stop it before preparing another activity.");
        else if (result === "validation-running") setError("Wait for manual validation to finish before preparing an activity.");
        else if (result === "unavailable") setError("This activity is no longer available. Refresh the catalog and try again.");
        else if (result === "hook-unavailable") setError("The Rosetta page hook is unavailable or stale. Reload the extension, refresh the Rosetta page, then prepare again.");
        else if (result === "mode-conflict") setError("Top-up and auto-completion were both selected. Switch both off, then enable only auto-completion and prepare again.");
        else if (result === "target-unavailable") setError("The prepared target has no matching activity identity. Refresh the curriculum and select the activity again.");
        else setError("This activity is stale. Refresh the catalog and try again.");
        return;
      }
      try {
        await browser.storage.session.set({
          [activityContextKey(tab.id)]: {
            lessonKey: createLessonKey(activity.courseId, activity.unitName, activity.lessonName),
            activityId: activity.activityId,
            unitName: activity.unitName,
            lessonName: activity.lessonName,
            previousActivityTitle: activity.title,
            targetTotalTimeMs: automationEnabled ? plan.targetTotalTimeMs : payloadTarget?.targetTotalTimeMs ?? null,
          },
        });
      } catch {
        setError("The activity is prepared, but its local context could not be saved.");
      }
      if (automationEnabled) {
        try {
          await clearQueueSelection();
        } catch {
          setError("The activity is prepared, but the popup queue could not be cleared.");
        }
      }
      const queuedAfter = automationQueue.length > 0 ? ` · ${automationQueue.length} queued after it` : "";
      let preparedStatus = `Opening “${activity.title}”`;
      if (automationEnabled) preparedStatus = `Starting “${activity.title}”${queuedAfter}`;
      else if (payloadTarget !== null && activity.recordedTimeStatus === "not-recorded") {
        preparedStatus = `Opening “${activity.title}” · top-up begins after its first save`;
      }
      setStatus(preparedStatus);
    } catch (cause) {
      setError(asErrorMessage(cause, "Could not prepare this activity."));
    } finally {
      setPreparingKey(null);
    }
  }
  async function handleStartQueue(): Promise<void> {
    const selection = queueSelectionRef.current;
    if (
      !automationEnabled || selection.length === 0 || automationActive || preparingKey !== null ||
      isStartingQueue || payloadSettingsLoading || isChangingPayloadSetting
    ) return;
    setIsStartingQueue(true);
    setError(null);
    setStatus(null);
    try {
      const tab = await getTab();
      if (typeof tab.id !== "number") throw new Error("Open a Rosetta Foundations page to start the queue.");
      const execution = await browser.scripting.executeScript({
        target: { tabId: tab.id },
        world: "MAIN",
        args: [AutomationHookKey, JSON.stringify(selection.map((entry) => entry.item))],
        func: (hookKey: string, serializedItems: string): StartQueuePageResult => {
          const hooks = globalThis as unknown as Record<string, unknown>;
          const hook = hooks[hookKey] as { startQueue?: unknown } | undefined;
          if (hook === undefined || typeof hook.startQueue !== "function") {
            return {
              ok: false,
              error: "The Rosetta page hook is unavailable or stale. Reload the extension, refresh the Rosetta page, then try again.",
            };
          }
          try {
            const startQueue = hook.startQueue as (items: string) => void;
            startQueue.call(hook, serializedItems);
            return { ok: true };
          } catch (cause) {
            return { ok: false, error: cause instanceof Error ? cause.message : String(cause) };
          }
        },
      });
      const result = execution[0]?.result as StartQueuePageResult | undefined;
      if (result === undefined || typeof result !== "object" || result === null || typeof result.ok !== "boolean") {
        setError("The Rosetta page hook is unavailable or stale. Reload the extension, refresh the Rosetta page, then try again.");
        return;
      }
      if (!result.ok) {
        setError(result.error);
        return;
      }
      try {
        await clearQueueSelection();
      } catch {
        setError("The queue started, but the popup queue could not be cleared.");
        return;
      }
      const rest = selection.length - 1;
      setStatus(`Starting “${selection[0].item.title}”${rest > 0 ? ` · ${rest} queued after it` : ""}`);
    } catch (cause) {
      setError(asErrorMessage(cause, "Could not start the activity queue."));
    } finally {
      setIsStartingQueue(false);
    }
  }

  const controlsBusy = automationActive || preparingKey !== null || isStartingQueue ||
    payloadSettingsLoading || isChangingPayloadSetting;
  const canStartQueue = automationEnabled && queueSelection.length > 0 && !controlsBusy;
  const queueSelectionKeys = new Set<string>();
  for (const entry of queueSelection) queueSelectionKeys.add(entry.key);
  const activitiesByKey = new Map<string, ActivityCard>();
  for (const activity of snapshot?.activities ?? []) {
    activitiesByKey.set(createActivityKey(activity.courseId, activity.unitName, activity.lessonName, activity.index, activity.title), activity);
  }
  const limitMinutes = MaximumIntentAdditionMs / 60_000;

  function queueEntryWaitMs(entry: AutomationQueueSelectionEntry): number {
    const activity = activitiesByKey.get(entry.key);
    if (activity === undefined) return queuedWaitMs(entry.item);
    const recorded = activity.recordedTimeStatus === "recorded" ? activity.recordedTimeMs ?? 0 : 0;
    return Math.max(0, entry.item.targetTotalTimeMs - recorded);
  }
  const queueTotalMs = queueSelection.reduce((total, entry) => total + queueEntryWaitMs(entry), 0);

  function selectMode(mode: ActivityMode): void {
    if (mode === activityMode) return;
    void handleModeToggle(mode === "off" ? activityMode as Exclude<ActivityMode, "off"> : mode);
  }

  let modeHint = "Opens activities without changing their time.";
  if (payloadModificationEnabled) modeHint = `Adds the missing time to native saves (up to ${limitMinutes} min).`;
  if (automationEnabled) modeHint = "Waits the missing time in real time, completes exercises, then advances.";
  if (automationActive) modeHint = "Mode is locked while a run is active.";

  return (
    <>
      <section className="card lesson-card">
        <div className="lesson-bar">
          <div className="lesson-title">
            {snapshot !== null ? (
              <>
                <span className="eyebrow">{snapshot.unitName}</span>
                <h2>{snapshot.lessonName}</h2>
              </>
            ) : previousLessonProgress !== null ? (
              <>
                <span className="eyebrow">{previousLessonProgress.unitName} · {previousLessonProgress.lessonName}</span>
                <h2>{previousLessonProgress.previousActivityTitle ?? "In an activity"}</h2>
              </>
            ) : (
              <>
                <span className="eyebrow">Foundations</span>
                <h2>{isLoading ? "Reading lesson…" : "No lesson detected"}</h2>
              </>
            )}
          </div>
          <button type="button" className="icon-btn" title="Refresh activities" aria-label="Refresh activities"
            onClick={() => void refreshCatalog()} disabled={isLoading}>
            <span className={isLoading ? "spin" : undefined} aria-hidden="true">↻</span>
          </button>
        </div>

        {snapshot?.recordedTotals != null && (
          <dl className="saved-totals" title="Sum of the time Rosetta has saved (total_time)">
            <div><dt>Lesson</dt><dd>{formatRecordedTime(snapshot.recordedTotals.lessonMs)}</dd></div>
            <div><dt>Unit</dt><dd>{formatRecordedTime(snapshot.recordedTotals.unitMs)}</dd></div>
            <div><dt>Course</dt><dd>{formatRecordedTime(snapshot.recordedTotals.courseMs)}</dd></div>
          </dl>
        )}
        <div className="segmented" role="radiogroup" aria-label="Activity mode">
          {([["off", "Normal"], ["top-up", "Top-up"], ["automation", "Auto"]] as const).map(([mode, label]) => (
            <button key={mode} type="button" role="radio" aria-checked={activityMode === mode}
              className={activityMode === mode ? "active" : undefined}
              disabled={controlsBusy} onClick={() => selectMode(mode)}>
              {label}
            </button>
          ))}
        </div>
        <p className="hint">{payloadSettingsLoading ? "Loading…" : modeHint}</p>

        {previousLessonProgress !== null && snapshot === null && error === null && (
          <p className="hint">
            {previousLessonProgress.targetTotalTimeMs !== null && <>Target {formatRecordedTime(previousLessonProgress.targetTotalTimeMs)} · </>}
            Return to the lesson to see its activities.
          </p>
        )}
      </section>

      {status !== null && <p className="callout callout-info" role="status">{status}</p>}
      {error !== null && (
        <p className="callout callout-error" role="alert">
          <span>{error}</span>
          <button type="button" className="icon-btn icon-btn-sm" aria-label="Dismiss" onClick={() => setError(null)}>×</button>
        </p>
      )}

      {automationEnabled && (
        <section className="card queue-card">
          <div className="section-head">
            <h3>Queue</h3>
            {queueSelection.length > 0 && (
              <span className="muted">{queueSelection.length} {queueSelection.length === 1 ? "activity" : "activities"} · ≈ {formatRecordedTime(queueTotalMs)}</span>
            )}
          </div>
          {queueSelection.length === 0 ? (
            <p className="hint">Press + on activities to queue them, or Run one directly.</p>
          ) : (
            <>
              <ol className="queue-list">
                {queueSelection.map((entry, position) => (
                  <li key={entry.key}>
                    <span className="queue-index">{position + 1}</span>
                    <span className="queue-text">
                      <span className="queue-title">{entry.item.title}</span>
                      <span className="muted">{entry.lessonLabel}</span>
                    </span>
                    <span className="queue-time">{formatRecordedTime(queueEntryWaitMs(entry))}</span>
                    <button type="button" className="icon-btn icon-btn-sm" aria-label={`Remove ${entry.item.title} from queue`}
                      disabled={controlsBusy} onClick={() => {
                        persistQueueSelection(updateAutomationQueueSelection(queueSelectionRef.current, entry.key, null, false));
                      }}>×</button>
                  </li>
                ))}
              </ol>
              <div className="button-row">
                <button type="button" className="btn-ghost" disabled={controlsBusy} onClick={() => void handleClearQueue()}>Clear</button>
                <button type="button" className="btn-primary grow" disabled={!canStartQueue} onClick={() => void handleStartQueue()}>
                  {isStartingQueue ? "Starting…" : `▶ Start queue`}
                </button>
              </div>
            </>
          )}
        </section>
      )}

      {snapshot !== null && snapshot.activities.length === 0 && <p className="empty">No activities in this lesson.</p>}
      {snapshot !== null && snapshot.activities.length > 0 && (
        <ul className="activity-list">
          {snapshot.activities.map((activity, position) => {
            const key = createActivityKey(activity.courseId, activity.unitName, activity.lessonName, activity.index, activity.title);
            const estimate = activityEstimateText(activity, estimates);
            const minutes = activityEstimate(activity, estimates);
            const plan = minutes === null ? null : planActivity(activity, minutes, automationEnabled);
            const planned = plan?.plannedArtificialAdditionMs ?? null;
            const timingReady = canPrepareTarget(activity, plan, payloadModificationEnabled, automationEnabled);
            const canPrepare = activity.available && minutes !== null && timingReady && !controlsBusy;
            const queued = queueSelectionKeys.has(key);

            let logged = "Time unknown";
            if (activity.recordedTimeStatus === "recorded") logged = `${formatRecordedTime(activity.recordedTimeMs)} logged`;
            else if (activity.recordedTimeStatus === "not-recorded") logged = "Not started";

            let chip: { text: string; tone: "ok" | "warn" | "muted" } | null = null;
            if (minutes === null) chip = { text: "Invalid target", tone: "warn" };
            else if (planned === 0) chip = { text: "Target met", tone: "ok" };
            else if (planned !== null) {
              chip = payloadModificationEnabled && planned > MaximumIntentAdditionMs
                ? { text: `Over ${limitMinutes} min limit`, tone: "warn" }
                : { text: `${formatRecordedTime(planned)} left`, tone: "muted" };
            } else if (plan !== null && plan.targetTotalTimeMs > MaximumIntentAdditionMs && payloadModificationEnabled) {
              chip = { text: `Over ${limitMinutes} min limit`, tone: "warn" };
            } else if (activity.recordedTimeStatus === "not-recorded") chip = { text: "Baseline on first save", tone: "muted" };

            const progress = minutes !== null && activity.recordedTimeStatus === "recorded" && activity.recordedTimeMs !== null
              ? Math.min(100, (activity.recordedTimeMs / (minutes * 60_000)) * 100)
              : 0;

            let actionLabel = automationEnabled ? "Run" : "Open";
            if (!activity.available) actionLabel = "Locked";
            if (preparingKey === key) actionLabel = "…";

            return (
              <li className={`activity${queued ? " is-queued" : ""}${activity.available ? "" : " is-locked"}`} key={key}>
                <div className="activity-main">
                  <span className="activity-title"><span className="muted">{position + 1}.</span> {activity.title}</span>
                  <span className="activity-meta">
                    <span>{logged}</span>
                    {chip !== null && <span className={`chip chip-${chip.tone}`}>{chip.text}</span>}
                  </span>
                  <span className="bar" aria-hidden="true"><span style={{ width: `${progress}%` }} /></span>
                </div>
                <label className="minutes" title={activity.recommendedMinutes === null ? "Target minutes" : `Target minutes (suggested ${activity.recommendedMinutes})`}>
                  <input type="number" min={ManualMinutesMin} max={ManualMinutesMax} step={1} value={estimate}
                    placeholder={activity.recommendedMinutes === null ? "—" : String(activity.recommendedMinutes)}
                    onChange={(event) => { const value = event.target.value; setEstimates((current) => ({ ...current, [key]: value })); saveEstimate(key, value); }}
                    aria-label={`Target minutes for ${activity.title}`} />
                  <span>min</span>
                </label>
                {automationEnabled && (
                  <button type="button" className={`icon-btn${queued ? " is-on" : ""}`} aria-pressed={queued}
                    title={queued ? "Remove from queue" : "Add to queue"} aria-label={`${queued ? "Remove from" : "Add to"} queue: ${activity.title}`}
                    disabled={queued ? controlsBusy : !canPrepare}
                    onClick={() => toggleQueueItem(activity, key, !queued)}>
                    {queued ? "✓" : "+"}
                  </button>
                )}
                <button type="button" className="btn-primary btn-sm" disabled={!canPrepare || preparingKey === key}
                  title={automationEnabled ? "Open and auto-complete this activity" : "Open this activity"}
                  onClick={() => void handlePrepare(activity)}>
                  {actionLabel}
                </button>
              </li>
            );
          })}
        </ul>
      )}
    </>
  );
}
