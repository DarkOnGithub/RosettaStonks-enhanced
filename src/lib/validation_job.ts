export const ValidationJobMessageType = "rosettastonks.validation.start" as const;
export const ValidationJobStatusStoragePrefix = "rosettastonks_validation_job";

export function validationJobStatusKey(tabId: number): string {
  return `${ValidationJobStatusStoragePrefix}:${tabId}`;
}

export type ValidationJobState = "running" | "succeeded" | "failed";

export interface ValidationJobStatus {
  tabId: number;
  requestId: string;
  documentUrl: string;
  status: ValidationJobState;
  error?: string;
}

export interface ValidationJobMessage {
  type: typeof ValidationJobMessageType;
  tabId: number;
  requestId: string;
  documentUrl: string;
}

export interface ValidationJobResponse {
  accepted: boolean;
  deduplicated?: boolean;
  error?: string;
}

export function isValidationJobMessage(value: unknown): value is ValidationJobMessage {
  if (typeof value !== "object" || value === null) return false;
  const message = value as Partial<ValidationJobMessage>;
  const tabId = message.tabId;
  const requestId = message.requestId;
  const documentUrl = message.documentUrl;
  return message.type === ValidationJobMessageType &&
    Number.isSafeInteger(tabId) && tabId >= 0 &&
    typeof requestId === "string" && requestId.length > 0 &&
    typeof documentUrl === "string" && documentUrl.length > 0;
}

export function validationJobError(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}
