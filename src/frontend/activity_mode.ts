import {
  AutomationLeaseStorageKey,
  AutomationPendingTargetStorageKey,
  AutomationPrepareEvent,
  AutomationSettingStorageKey,
  ValidationLeaseStorageKey,
} from "../lib/activity_automation.ts";
import {
  PathScorePayloadEnabledStorageKey,
  PathScorePayloadSettingStorageKey,
  PathScorePendingTargetStorageKey,
  PathScoreToggleEvent,
} from "../lib/path_score.ts";
import {
  AutomationQueueErrorStorageKey,
  AutomationQueueSelectionStorageKey,
  AutomationQueueStorageKey,
} from "../lib/automation_queue.ts";

export type ActivityMode = "off" | "top-up" | "automation";

/** A preference change disarms both preparations; enabling alone never starts work. */
export async function setActivityMode(tabId: number, mode: ActivityMode): Promise<void> {
  const tab = await browser.tabs.get(tabId);
  if (typeof tab.url !== "string") throw new Error("The Foundations tab is unavailable.");
  const execution = await browser.scripting.executeScript({
    target: { tabId }, world: "MAIN",
    args: [tab.url, AutomationLeaseStorageKey, ValidationLeaseStorageKey, PathScorePayloadEnabledStorageKey,
      PathScorePendingTargetStorageKey, AutomationPendingTargetStorageKey, AutomationQueueStorageKey,
      AutomationQueueErrorStorageKey, PathScoreToggleEvent, AutomationPrepareEvent],
    func: (expectedUrl: string, automationLease: string, validationLease: string, enabled: string,
      topupTarget: string, automationTarget: string, automationQueue: string, automationQueueError: string,
      toggleEvent: string, prepareEvent: string): boolean => {
      if (location.href !== expectedUrl || location.hostname !== "totale.rosettastone.com" ||
        sessionStorage.getItem(automationLease) !== null || sessionStorage.getItem(validationLease) !== null) return false;
      sessionStorage.setItem(enabled, "false");
      sessionStorage.removeItem(topupTarget);
      sessionStorage.removeItem(automationTarget);
      sessionStorage.removeItem(automationQueue);
      sessionStorage.removeItem(automationQueueError);
      dispatchEvent(new Event(toggleEvent));
      dispatchEvent(new Event(prepareEvent));
      return true;
    },
  });
  if (execution[0]?.result !== true) throw new Error("Stop automation or wait for validation, then change the mode on the intended page.");
  const settings: Record<string, unknown> = {
    [PathScorePayloadSettingStorageKey]: mode === "top-up",
    [AutomationSettingStorageKey]: mode === "automation",
  };
  if (mode !== "automation") settings[AutomationQueueSelectionStorageKey] = [];
  await browser.storage.session.set(settings);
}
