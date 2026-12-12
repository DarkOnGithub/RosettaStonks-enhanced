import React, { JSX, useEffect, useRef, useState } from "react";
import { FoundationsCourseRequestKey } from "../../lib/env.ts";
import {
  validationJobStatusKey,
  type ValidationJobStatus,
} from "../../lib/validation_job.ts";
import { Feature, Service } from "../service.ts";

interface IProps {
  service: Service | null;
  onError: (e: Error) => void;
  automationActive: boolean;
}

export default function ValidateForm({ service, onError, automationActive }: IProps): JSX.Element {
  const [available, setAvailable] = useState<boolean>(false);
  const [status, setStatus] = useState<ValidationJobStatus | undefined>();
  const lastFailure = useRef<string | undefined>();
  const [starting, setStarting] = useState(false);
  const boundTab = useRef<{ id: number; url: string }>();

  useEffect(() => {
    if (!service) {
      setAvailable(false);
      setStatus(undefined);
      return;
    }

    let active = true;
    let boundTabId: number | undefined;
    boundTab.current = undefined;
    const refreshAvailability = (): void => {
      void service.isFeatureReady(Feature.ValidateLesson).then(
        (value) => {
          if (active) setAvailable(value);
        },
        () => {
          if (active) setAvailable(false);
        },
      );
    };
    const refreshStatus = async (): Promise<void> => {
      const [tab] = await browser.tabs.query({ active: true, currentWindow: true });
      if (!active || typeof tab?.id !== "number" || typeof tab.url !== "string") return;
      if (boundTabId === undefined) {
        boundTabId = tab.id;
        boundTab.current = { id: tab.id, url: tab.url };
      }
      if (boundTabId !== tab.id) return;
      const values = await browser.storage.session.get(validationJobStatusKey(boundTabId));
      if (!active || boundTabId !== tab.id) return;
      const next = relevantStatus(values[validationJobStatusKey(boundTabId)] as ValidationJobStatus | undefined);
      setStatus(next);
      reportFailure(next);
    };
    const relevantStatus = (next: ValidationJobStatus | undefined): ValidationJobStatus | undefined => {
      if (next === undefined || boundTab.current === undefined || next.tabId !== boundTab.current.id) return undefined;
      const current = new URL(boundTab.current.url);
      const captured = new URL(next.documentUrl);
      return current.origin === captured.origin &&
          (current.pathname === captured.pathname || current.pathname === "/")
        ? next
        : undefined;
    };
    const reportFailure = (next: ValidationJobStatus | undefined): void => {
      if (next?.status !== "failed" || next.error === undefined || lastFailure.current === next.error) return;
      lastFailure.current = next.error;
      onError(new Error(next.error));
    };
    const onStorageChanged = (
      changes: Record<string, { newValue?: unknown }>,
      areaName: string,
    ): void => {
      if (areaName !== "session") return;
      const statusKey = boundTabId === undefined ? undefined : validationJobStatusKey(boundTabId);
      if (statusKey !== undefined && changes[statusKey] !== undefined) {
        const next = relevantStatus(changes[statusKey].newValue as ValidationJobStatus | undefined);
        if (active) {
          setStatus(next);
          reportFailure(next);
        }
      }
      if (Object.keys(changes).some((key) => key.startsWith(`${FoundationsCourseRequestKey}:`))) {
        refreshAvailability();
      }
    };

    refreshAvailability();
    void refreshStatus();
    browser.storage.onChanged.addListener(onStorageChanged);
    return () => {
      active = false;
      browser.storage.onChanged.removeListener(onStorageChanged);
    };
  }, [service, onError]);

  const onClick = async (): Promise<void> => {
    if (service === null || starting || status?.status === "running" || automationActive || boundTab.current === undefined) return;
    setStarting(true);
    try {
      const [tab] = await browser.tabs.query({ active: true, currentWindow: true });
      if (tab?.id !== boundTab.current.id || tab.url !== boundTab.current.url) {
        throw new Error("The activity changed. Reopen the popup on the intended activity.");
      }
      await service.validateLesson();
    } catch (error) {
      onError(error instanceof Error ? error : new Error(String(error)));
    } finally {
      setStarting(false);
    }
  };

  let content = "✓ Validate activity";
  if (starting) content = "Starting…";
  if (status?.status === "running") content = "Validating…";
  else if (status?.status === "succeeded") content = "✓ Saved";
  else if (status?.status === "failed") content = "Validation failed · Retry";

  let hint = "Saves pending time and confirms completion.";
  if (!available && status === undefined) hint = "Complete one exercise to enable.";
  if (automationActive) hint = "Unavailable during auto-completion.";

  return (
    <section className="card validate-card">
      <span className="hint">{hint}</span>
      <button type="button" onClick={onClick}
        disabled={!available || starting || status?.status === "running" || automationActive}>
        {content}
      </button>
    </section>
  );
}
