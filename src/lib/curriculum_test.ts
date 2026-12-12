import {
  createActivityKey,
  createActivityTargetPlan,
  createAutomationTargetPlan,
  isActivityTargetPlanWithinLimit,
  createLessonKey,
  formatRecordedTime,
  isValidManualMinutes,
  parseRecommendedMinutes,
} from "./curriculum.ts";

function assert(condition: unknown, message: string): asserts condition {
  if (!condition) throw new Error(message);
}

function assertEquals<T>(actual: T, expected: T): void {
  if (actual !== expected) {
    throw new Error(`Expected ${String(expected)}, got ${String(actual)}`);
  }
}

Deno.test("parses localized positive minute labels", () => {
  assertEquals(parseRecommendedMinutes("Conversation · 15 minutes"), 15);
  assertEquals(parseRecommendedMinutes("Lección · 10 minutos"), 10);
  assertEquals(parseRecommendedMinutes("Übung · 5 Minuten"), 5);
  assertEquals(parseRecommendedMinutes("活动 · 20 分钟"), 20);
  assertEquals(parseRecommendedMinutes("No duration here"), null);
  assertEquals(parseRecommendedMinutes("0 minutes"), null);
  assertEquals(parseRecommendedMinutes("1.5 minutes"), null);
});

Deno.test("validates bounded whole-minute manual estimates", () => {
  assert(isValidManualMinutes("1"), "one minute should be valid");
  assert(isValidManualMinutes(" 240 "), "the upper bound should be valid");
  assert(!isValidManualMinutes("0"), "zero should be invalid");
  assert(!isValidManualMinutes("241"), "values above the bound should be invalid");
  assert(!isValidManualMinutes("2.5"), "fractional minutes should be invalid");
  assert(!isValidManualMinutes(""), "empty estimates should be invalid");
});

Deno.test("formats safe recorded durations", () => {
  assertEquals(formatRecordedTime(0), "0m 0s");
  assertEquals(formatRecordedTime(61_000), "1m 1s");
  assertEquals(formatRecordedTime(3_661_000), "1h 1m 1s");
  assertEquals(formatRecordedTime(null), "Time unavailable");
  assertEquals(formatRecordedTime(-1), "Time unavailable");
  assertEquals(formatRecordedTime(Number.NaN), "Time unavailable");
});

Deno.test("creates deterministic distinct activity keys", () => {
  const key = createActivityKey("course", "Unit 1", "Lesson 2", 3, "Greetings");
  assertEquals(
    key,
    'curriculum_activity:["course","Unit 1","Lesson 2",3,"Greetings"]',
  );
  assert(
    key !== createActivityKey("course", "Unit 1", "Lesson 2", 4, "Greetings"),
    "activity index should distinguish keys",
  );
  assert(
    key !== createActivityKey("course", "Unit 1", "Lesson 2", 3, "Farewells"),
    "activity title should distinguish keys",
  );
  assert(
    key !== createActivityKey("course", "Unit 2", "Lesson 2", 3, "Greetings"),
    "unit should distinguish keys",
  );
});

Deno.test("creates deterministic lesson keys", () => {
  const key = createLessonKey("course", "Unit 1", "Lesson 2");
  assertEquals(key, 'curriculum_lesson:["course","Unit 1","Lesson 2"]');
  assert(
    key !== createLessonKey("course", "Unit 2", "Lesson 2"),
    "unit should distinguish lesson keys",
  );
});

Deno.test("plans unknown baselines without inventing recorded time", () => {
  const plan = createActivityTargetPlan(30, null, "not-recorded");
  assert(plan !== null, "a missing record can still be prepared");
  assertEquals(plan.targetTotalTimeMs, 30 * 60_000);
  assertEquals(plan.plannedArtificialAdditionMs, null);
  assertEquals(createActivityTargetPlan(30, null, "unavailable"), null);
  assert(isActivityTargetPlanWithinLimit(plan, 32 * 60_000), "unknown baseline target within cap should be allowed");
  assert(!isActivityTargetPlanWithinLimit(createActivityTargetPlan(33, null, "not-recorded"), 32 * 60_000), "unknown baseline target above cap should be refused");
});

Deno.test("plans a per-activity top-up from a verified cumulative baseline", () => {
  const plan = createActivityTargetPlan(30, 8 * 60_000, "recorded");
  assert(plan !== null, "recorded activity should have a plan");
  assertEquals(plan.targetTotalTimeMs, 30 * 60_000);
  assertEquals(plan.plannedArtificialAdditionMs, 22 * 60_000);
  assertEquals(
    createActivityTargetPlan(5, 8 * 60_000, "recorded")?.plannedArtificialAdditionMs,
    0,
  );
});

Deno.test("auto-completion treats a missing record as a verified zero", () => {
  assertEquals(createAutomationTargetPlan(30, null, "not-recorded")?.plannedArtificialAdditionMs, 30 * 60_000);
  assertEquals(createAutomationTargetPlan(30, null, "unavailable"), null);
  assertEquals(createAutomationTargetPlan(40, 10 * 60_000, "recorded")?.plannedArtificialAdditionMs, 30 * 60_000);
});
