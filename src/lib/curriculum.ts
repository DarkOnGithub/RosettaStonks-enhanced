export interface ActivityCard {
  courseId: string;
  unitName: string;
  lessonName: string;
  index: number;
  title: string;
  recommendedMinutes: number | null;
  available: boolean;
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
