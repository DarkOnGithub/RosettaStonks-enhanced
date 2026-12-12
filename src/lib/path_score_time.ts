import type { PathScoreActivityIdentity } from "./path_score_verification.ts";

export const PathScoreMaxDeltaTimeMs = 480_000;
export const PathScoreMaxAdditionalTimeMsPerIntent = 32 * 60_000;

export function pathScoreTimingLockName(url: string, identity: PathScoreActivityIdentity): string {
  const scope = [identity.course, identity.unit_index, identity.lesson_index, identity.path_type, identity.occurrence];
  return `rosettastonks:path-score:${new URL(url).pathname}:${JSON.stringify(scope)}`;
}

export function rewritePathScoreXml(
  body: string,
  deltaTimeMs: number,
): string | null {
  if (!Number.isSafeInteger(deltaTimeMs) || deltaTimeMs <= 0 || deltaTimeMs > PathScoreMaxDeltaTimeMs) return null;

  const deltaMatch = /(<(?:[\w.-]+:)?delta_time\b[^>]*>)[\s\S]*?(<\/(?:[\w.-]+:)?delta_time\s*>)/i.exec(body);
  if (!deltaMatch || deltaMatch.index === undefined) return null;

  return body.slice(0, deltaMatch.index) +
    `${deltaMatch[1]}${deltaTimeMs}${deltaMatch[2]}` +
    body.slice(deltaMatch.index + deltaMatch[0].length);
}
