import { foundationsCourseRequestKey } from "../lib/env.ts";
import type { Request } from "../lib/request.ts";
import { validateCapturedRequest } from "../frontend/service.ts";
import {
  isValidationJobMessage,
  validationJobError,
  ValidationJobMessageType,
  validationJobStatusKey,
  type ValidationJobMessage,
  type ValidationJobResponse,
  type ValidationJobStatus,
} from "../lib/validation_job.ts";
const jobs = new Map<number, { message: ValidationJobMessage; promise: Promise<void> }>();
const reservations = new Map<number, ValidationJobMessage>();

type SendResponse = (response: ValidationJobResponse) => void;

async function getCapturedRequest(tabId: number): Promise<Request | undefined> {
  const key = foundationsCourseRequestKey(tabId);
  const values = await browser.storage.session.get(key) as Record<string, unknown>;
  return values[key] as Request | undefined;
}

function matchesSnapshot(req: Request | undefined, message: ValidationJobMessage): req is Request {
  return req !== undefined && req.tabId === message.tabId &&
    req.requestId === message.requestId && req.documentUrl === message.documentUrl;
}

async function storeStatus(status: ValidationJobStatus): Promise<void> {
  await browser.storage.session.set({
    [validationJobStatusKey(status.tabId)]: status,
  });
}

function respond(sendResponse: SendResponse, response: ValidationJobResponse): void {
  try {
    sendResponse(response);
  } catch {
    // The popup may close after the worker accepts the job.
  }
}

async function runJob(
  message: ValidationJobMessage,
  request: Request,
): Promise<void> {
  try {
    await validateCapturedRequest(request);
    await storeStatus({
      tabId: message.tabId,
      requestId: message.requestId,
      documentUrl: message.documentUrl,
      status: "succeeded",
    });
  } catch (error) {
    const messageText = validationJobError(error);
    try {
      await storeStatus({
        tabId: message.tabId,
        requestId: message.requestId,
        documentUrl: message.documentUrl,
        status: "failed",
        error: messageText,
      });
    } catch {
      // Storage failures cannot be surfaced after the response channel closes.
    }
    throw error;
  }
}

async function acceptJob(
  message: ValidationJobMessage,
  sendResponse: SendResponse,
): Promise<void> {
  const active = jobs.get(message.tabId)?.message ?? reservations.get(message.tabId);
  if (active !== undefined) {
    const sameActivity = active.requestId === message.requestId &&
      active.documentUrl === message.documentUrl;
    respond(sendResponse, sameActivity
      ? { accepted: true, deduplicated: true }
      : { accepted: false, error: "Validation is already running for another activity in this tab" });
    return;
  }
  reservations.set(message.tabId, message);
  try {
    const request = await getCapturedRequest(message.tabId);
    if (!matchesSnapshot(request, message)) {
      const error = "The captured validation request no longer matches the intended activity";
      await storeStatus({
        tabId: message.tabId,
        requestId: message.requestId,
        documentUrl: message.documentUrl,
        status: "failed",
        error,
      });
      respond(sendResponse, { accepted: false, error });
      return;
    }
    await storeStatus({
      tabId: message.tabId,
      requestId: message.requestId,
      documentUrl: message.documentUrl,
      status: "running",
    });

    const job = runJob(message, request);
    jobs.set(message.tabId, { message, promise: job });
    job.finally(() => {
      if (jobs.get(message.tabId)?.promise === job) jobs.delete(message.tabId);
    }).catch(() => {
      // The durable failed status was written by runJob.
    });
    respond(sendResponse, { accepted: true, deduplicated: false });
  } finally {
    reservations.delete(message.tabId);
  }
}

export function setupValidationListener(): void {
  browser.runtime.onMessage.addListener(
    (rawMessage: unknown, _sender: unknown, sendResponse: SendResponse): boolean | undefined => {
      if (!isValidationJobMessage(rawMessage) || rawMessage.type !== ValidationJobMessageType) {
        return undefined;
      }
      void acceptJob(rawMessage, sendResponse).catch((error: unknown) => {
        const message = validationJobError(error);
        respond(sendResponse, { accepted: false, error: message });
      });
      return true;
    },
  );
}
