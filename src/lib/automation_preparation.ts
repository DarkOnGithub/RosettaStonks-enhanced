import {
  AutomationPendingTargetStorageKey,
  AutomationPrepareEvent,
  isAutomationTarget,
  type AutomationActivity,
  type AutomationAPI,
} from "./activity_automation.ts";

export interface AutomationPreparationHost {
  storage: Pick<Storage, "getItem" | "removeItem">;
  url(): string;
  now(): number;
  schedule(callback: () => void, delayMs: number): number;
  cancel(handle: number): void;
  addEventListener(type: string, callback: () => void): void;
  removeEventListener(type: string, callback: () => void): void;
  prepareNative(): AutomationActivity | null;
}

/** A preparation crosses a native page load once; an already-started run never resumes. */
export function installPreparedAutomation(api: AutomationAPI, host: AutomationPreparationHost): () => void {
  let timer: number | null = null;
  let starting = false;
  let disposed = false;

  function cancelTimer(): void {
    if (timer !== null) host.cancel(timer);
    timer = null;
  }

  function checkPreparation(): void {
    cancelTimer();
    if (disposed || starting) return;
    const raw = host.storage.getItem(AutomationPendingTargetStorageKey);
    if (raw === null) return;
    let target: unknown;
    try { target = JSON.parse(raw); } catch { target = null; }
    if (!isAutomationTarget(target)) {
      host.storage.removeItem(AutomationPendingTargetStorageKey);
      return;
    }
    const url = host.url();
    const parsedUrl = new URL(url);
    if (parsedUrl.protocol !== "https:" || parsedUrl.hostname !== "totale.rosettastone.com") return;
    const currentId = /\/PATH_(\d+)\/?$/u.exec(parsedUrl.pathname)?.[1];
    const expired = target.expiresAt <= host.now();
    const wrongActivity = currentId !== undefined && currentId !== target.activityId;
    if (!expired && !wrongActivity) {
      if (currentId === undefined) {
        timer = host.schedule(checkPreparation, 1_000);
        return;
      }
      try {
        // Native startup is local: dismiss only its known microphone prompt and wait through splash/loading.
        if (host.prepareNative() === null) {
          timer = host.schedule(checkPreparation, 1_000);
          return;
        }
        api.activity();
      } catch {
        timer = host.schedule(checkPreparation, 1_000);
        return;
      }
    }
    // Consume before any async work so popup closure/reload cannot duplicate a run.
    host.storage.removeItem(AutomationPendingTargetStorageKey);
    starting = true;
    void api.command({ action: "start", expectedUrl: url, target }).catch(() => {
      // The controller records a failed preparation in its ordinary status.
    }).finally(() => {
      starting = false;
      checkPreparation();
    });
  }

  host.addEventListener(AutomationPrepareEvent, checkPreparation);
  host.addEventListener("pagehide", cancelTimer);
  checkPreparation();
  return () => {
    disposed = true;
    cancelTimer();
    host.removeEventListener(AutomationPrepareEvent, checkPreparation);
    host.removeEventListener("pagehide", cancelTimer);
  };
}
