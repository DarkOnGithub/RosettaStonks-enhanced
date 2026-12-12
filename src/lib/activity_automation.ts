import type { PathScoreActivityIdentity } from "./path_score_verification.ts";
import { ManualMinutesMax } from "./curriculum.ts";

export const AutomationHookKey = "__rosettastonks_activity_automation__";
export const AutomationStatusStorageKey = "rosettastonks_activity_automation_status";
export const AutomationLeaseStorageKey = "rosettastonks_activity_automation_active";
export const ValidationLeaseStorageKey = "rosettastonks_activity_validation_active";
export const AutomationSettingStorageKey = "activity_automation_enabled";
export const AutomationPendingTargetStorageKey = "rosettastonks_activity_automation_target";
export const AutomationPrepareEvent = "rosettastonks:automation-prepared";
export const AutomationBackgroundEvent = "rosettastonks:automation-background";
export const AutomationBackgroundMessageType = "rosettastonks.automation.background";
export const AutomationMaxTargetTimeMs = ManualMinutesMax * 60_000;

export interface AutomationTarget {
  activityId: string;
  identity: PathScoreActivityIdentity;
  targetTotalTimeMs: number;
  intentId: string;
  expiresAt: number;
}

export function isAutomationTarget(value: unknown): value is AutomationTarget {
  if (typeof value !== "object" || value === null) return false;
  const target = value as Partial<AutomationTarget>;
  const identity = target.identity;
  return typeof target.activityId === "string" && /^\d+$/u.test(target.activityId) &&
    typeof target.intentId === "string" && target.intentId.length > 0 &&
    Number.isSafeInteger(target.expiresAt) &&
    Number.isSafeInteger(target.targetTotalTimeMs) && target.targetTotalTimeMs! > 0 &&
    target.targetTotalTimeMs! <= AutomationMaxTargetTimeMs &&
    typeof identity === "object" && identity !== null &&
    typeof identity.course === "string" && identity.course.length > 0 &&
    typeof identity.path_type === "string" && identity.path_type.length > 0 &&
    [identity.unit_index, identity.lesson_index, identity.occurrence].every((field) => typeof field === "string" && /^\d+$/u.test(field));
}

export interface AutomationExercise {
  stepId: string;
  index: number;
  challenges: number;
  speech: boolean;
}

export interface AutomationActivity {
  documentUrl: string;
  activityId: string;
  identity: PathScoreActivityIdentity;
  exercises: AutomationExercise[];
  currentStepId: string;
}

export interface AutomationPageAdapter {
  readActivity(): AutomationActivity;
  readRecordedTime(signal: AbortSignal): Promise<number>;
  keepAlive(): void;
  pause(): void;
  restore(): void;
  save(exercise: AutomationExercise, signal: AbortSignal): Promise<number>;
  advance(exercise: AutomationExercise, signal: AbortSignal): Promise<void>;
  returnTo(exercise: AutomationExercise, signal: AbortSignal): Promise<void>;
}

export type AutomationState = "running" | "saving" | "paused" | "completed" | "stopped" | "failed";

export interface AutomationStatus {
  state: AutomationState;
  documentUrl: string;
  activityId: string;
  exerciseIndex: number;
  exerciseCount: number;
  stepId: string;
  elapsedMs: number;
  durationMs: number;
  targetTotalTimeMs: number;
  recordedTimeMs: number | null;
  remainingMs: number;
  error: string | null;
}

export interface AutomationCommand {
  action: "status" | "start" | "pause" | "resume" | "stop";
  expectedUrl?: string;
  target?: AutomationTarget;
}

export interface AutomationAPI {
  activity(): AutomationActivity;
  command(command: AutomationCommand): Promise<AutomationStatus | null>;
}

export function isAutomationActive(status: AutomationStatus | null): boolean {
  return status !== null && (status.state === "running" || status.state === "saving" || status.state === "paused");
}
