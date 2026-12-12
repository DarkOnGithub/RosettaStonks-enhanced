import {
  AutomationBackgroundEvent,
  AutomationBackgroundMessageType,
} from "../lib/activity_automation.ts";

let lastActivityState = false;

function sendActivityState(active: boolean): void {
  void browser.runtime.sendMessage({
    type: AutomationBackgroundMessageType,
    active,
    documentUrl: location.href,
  }).then(function (response: { success: boolean; error?: string }): void {
    if (!response.success) console.error("Failed to protect automation background tab", response.error);
  }).catch(function (error: unknown): void {
    console.error("Failed to send automation background state", error);
  });
}

function setActivityState(active: boolean): void {
  if (active === lastActivityState) return;
  lastActivityState = active;
  sendActivityState(active);
}

function handleAutomationBackground(event: Event): void {
  const active = (event as CustomEvent<unknown>).detail;
  if (typeof active !== "boolean") return;
  setActivityState(active);
}

function releaseActivityState(): void {
  setActivityState(false);
}

window.addEventListener(AutomationBackgroundEvent, handleAutomationBackground);
window.addEventListener("pagehide", releaseActivityState);
