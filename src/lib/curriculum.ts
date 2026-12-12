import type { PathScoreActivityIdentity } from "./path_score_verification.ts";

export interface ActivityCard {
  courseId: string;
  unitName: string;
  lessonName: string;
  index: number;
  title: string;
  activityId: string | null;
  trackingIdentity: PathScoreActivityIdentity | null;
  recommendedMinutes: number | null;
  available: boolean;
  recordedTimeMs: number | null;
  recordedTimeStatus: "recorded" | "not-recorded" | "unavailable";
}

export interface ActivityTargetPlan {
  targetTotalTimeMs: number;
  plannedArtificialAdditionMs: number | null;
}

export function createActivityTargetPlan(
  targetMinutes: number,
  recordedTimeMs: number | null,
  recordedTimeStatus: ActivityCard["recordedTimeStatus"],
): ActivityTargetPlan | null {
  if (
    !Number.isSafeInteger(targetMinutes) ||
    targetMinutes <= 0
  ) {
    return null;
  }
  const targetTotalTimeMs = targetMinutes * 60_000;
  if (!Number.isSafeInteger(targetTotalTimeMs)) return null;
  if (recordedTimeStatus === "not-recorded") {
    return {
      targetTotalTimeMs,
      plannedArtificialAdditionMs: null,
    };
  }
  if (recordedTimeStatus !== "recorded") return null;
  const recordedTotalTimeMs = recordedTimeMs;
  if (
    recordedTotalTimeMs === null ||
    !Number.isSafeInteger(recordedTotalTimeMs) ||
    recordedTotalTimeMs < 0
  ) {
    return null;
  }
  return {
    targetTotalTimeMs,
    plannedArtificialAdditionMs: Math.max(0, targetTotalTimeMs - recordedTotalTimeMs),
  };
}

export function createAutomationTargetPlan(
  targetMinutes: number,
  recordedTimeMs: number | null,
  recordedTimeStatus: ActivityCard["recordedTimeStatus"],
): ActivityTargetPlan | null {
  // Auto-completion treats a tracking response with no matching row as a verified zero.
  if (recordedTimeStatus === "not-recorded") return createActivityTargetPlan(targetMinutes, 0, "recorded");
  return createActivityTargetPlan(targetMinutes, recordedTimeMs, recordedTimeStatus);
}

export function isActivityTargetPlanWithinLimit(
  plan: ActivityTargetPlan | null,
  maximumAdditionalTimeMs: number,
): boolean {
  if (
    plan === null ||
    !Number.isSafeInteger(maximumAdditionalTimeMs) ||
    maximumAdditionalTimeMs <= 0
  ) {
    return false;
  }
  const amount = plan.plannedArtificialAdditionMs ?? plan.targetTotalTimeMs;
  return amount <= maximumAdditionalTimeMs;
}

export function formatRecordedTime(milliseconds: number | null): string {
  if (
    milliseconds === null ||
    !Number.isSafeInteger(milliseconds) ||
    milliseconds < 0
  ) {
    return "Time unavailable";
  }

  const totalSeconds = Math.floor(milliseconds / 1000);
  const hours = Math.floor(totalSeconds / 3600);
  const minutes = Math.floor((totalSeconds % 3600) / 60);
  const seconds = totalSeconds % 60;
  if (hours > 0) return `${hours}h ${minutes}m ${seconds}s`;
  return `${minutes}m ${seconds}s`;
}

/** Manual estimates are whole minutes from 1 through 240 (four hours). */
export const ManualMinutesMin = 1;
export const ManualMinutesMax = 240;

export const CurriculumEstimatesStorageKey = "curriculum_manual_estimates";

const minuteLabelPattern = /(?<![\p{L}\d.,])(\d{1,9})(?![\d.,])\s*(?:minutes?|mins?|minutos?|minuti|minuten|分钟|分|분|دقائق?|минут(?:ы|а)?)/iu;

export function parseRecommendedMinutes(text: string): number | null {
  const match = minuteLabelPattern.exec(text);
  if (match === null) return null;

  const minutes = Number(match[1]);
  if (!Number.isSafeInteger(minutes) || minutes <= 0) return null;
  return minutes;
}

export function isValidManualMinutes(text: string): boolean {
  const value = text.trim();
  if (!/^\d+$/.test(value)) return false;

  const minutes = Number(value);
  return Number.isSafeInteger(minutes) &&
    minutes >= ManualMinutesMin && minutes <= ManualMinutesMax;
}

export function createLessonKey(
  courseId: string,
  unitName: string,
  lessonName: string,
): string {
  return `curriculum_lesson:${JSON.stringify([courseId, unitName, lessonName])}`;
}

export function createActivityKey(
  courseId: string,
  unitName: string,
  lessonName: string,
  index: number,
  title: string,
): string {
  return `curriculum_activity:${JSON.stringify([
    courseId,
    unitName,
    lessonName,
    index,
    title,
  ])}`;
}
