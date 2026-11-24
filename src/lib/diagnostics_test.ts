import {
  createTrackingEvent,
  summarizeTrackingEvents,
  trackingEventsToCsv,
  trackingEventsToJson,
  TrackingDiagnosticsStorageKey,
  upsertTrackingEvent,
} from "./diagnostics.ts";
import type { TrackingEvent } from "./diagnostics.ts";

function assert(condition: unknown, message: string): asserts condition {
  if (!condition) throw new Error(message);
}

function assertEquals<T>(actual: T, expected: T): void {
  if (JSON.stringify(actual) !== JSON.stringify(expected)) {
    throw new Error(
      `Expected ${JSON.stringify(expected)}, got ${JSON.stringify(actual)}`,
    );
  }
}

function event(overrides: Partial<TrackingEvent> = {}): TrackingEvent {
  return {
    requestId: "request-1",
    kind: "path_score",
    timestamp: "2026-01-01T00:00:00.000Z",
    activityId: "activity-1",
    stepId: null,
    deltaTimeMs: 10,
    scoreCorrect: 1,
    scoreTotal: 2,
    status: "completed",
    responseStatus: 200,
    error: null,
    ...overrides,
  };
}

Deno.test("classifies tracking paths and parses request fields", () => {
  const pathScore = createTrackingEvent({
    requestId: "abc",
    method: "POST",
    url:
      "https://tracking.example/path_scores?path_media_id=activity-7&path_step_media_id=step-3",
    timestamp: 1767225600000,
    body:
      "<path_score><delta_time>123</delta_time><score_correct>4</score_correct><number_of_challenges>5</number_of_challenges></path_score>",
  });
  assertEquals(pathScore, {
    requestId: "abc",
    kind: "path_score",
    timestamp: "2026-01-01T00:00:00.000Z",
    activityId: "activity-7",
    stepId: "step-3",
    deltaTimeMs: 123,
    scoreCorrect: 4,
    scoreTotal: 5,
    status: "pending",
    responseStatus: null,
    error: null,
  });

  const stepScore = createTrackingEvent({
    requestId: "def",
    method: "GET",
    url: "https://tracking.example/path_step_scores?path_step_media_id=step-8",
    timestamp: 1767225600000,
    body: null,
  });
  assert(stepScore !== null, "step score should be classified");
  assertEquals(stepScore?.kind, "path_step_score");
  assertEquals(stepScore?.activityId, null);
  assertEquals(stepScore?.stepId, "step-8");
  assertEquals(TrackingDiagnosticsStorageKey, "tracking_diagnostics");
});

Deno.test("malformed URLs and XML-like bodies are safe", () => {
  assertEquals(
    createTrackingEvent({
      requestId: "bad",
      method: "POST",
      url: "not a URL",
      timestamp: 1767225600000,
      body: "<delta_time>1",
    }),
    null,
  );

  const malformedBody = createTrackingEvent({
    requestId: "bad-body",
    method: "POST",
    url: "https://tracking.example/path_scores",
    timestamp: 1767225600000,
    body: "<delta_time>nope</delta_time><score_correct>Infinity</score_correct>",
  });
  assertEquals(malformedBody?.deltaTimeMs, null);
  assertEquals(malformedBody?.scoreCorrect, null);
  assertEquals(malformedBody?.scoreTotal, null);
  assertEquals(
    createTrackingEvent({
      requestId: "bad-time",
      method: "POST",
      url: "https://tracking.example/path_scores",
      timestamp: Number.NaN,
      body: null,
    }),
    null,
  );
  assertEquals(
    createTrackingEvent({
      requestId: "other",
      method: "POST",
      url: "https://tracking.example/other",
      timestamp: 1767225600000,
      body: null,
    }),
    null,
  );
});

Deno.test("upsert replaces by request ID and bounds new events", () => {
  const first = event({ requestId: "first" });
  const second = event({ requestId: "second" });
  const replacement = event({ requestId: "first", status: "failed", error: "timeout" });
  const initial = [first, second];

  assertEquals(upsertTrackingEvent(initial, replacement), [replacement, second]);
  assertEquals(initial, [first, second]);
  assertEquals(upsertTrackingEvent([first], second, 1), [second]);
  assertEquals(upsertTrackingEvent([], second, 0), []);
  assertEquals(upsertTrackingEvent([first], second, 2), [second, first]);
});

Deno.test("summarizes by activity and preserves null score aggregates", () => {
  const summaries = summarizeTrackingEvents([
    event({ requestId: "a", timestamp: "2026-01-01T00:00:01.000Z" }),
    event({
      requestId: "b",
      kind: "path_step_score",
      timestamp: "2026-01-01T00:00:03.000Z",
      deltaTimeMs: 5,
      scoreCorrect: null,
      scoreTotal: null,
    }),
    event({
      requestId: "c",
      activityId: null,
      kind: "path_step_score",
      timestamp: "2026-01-01T00:00:02.000Z",
      deltaTimeMs: null,
      scoreCorrect: null,
      scoreTotal: null,
    }),
  ]);

  assertEquals(summaries, [
    {
      activityId: "activity-1",
      pathScores: 1,
      stepScores: 1,
      deltaTimeMs: 15,
      scoreCorrect: 1,
      scoreTotal: 2,
      latestTimestamp: "2026-01-01T00:00:03.000Z",
    },
    {
      activityId: "unknown",
      pathScores: 0,
      stepScores: 1,
      deltaTimeMs: 0,
      scoreCorrect: null,
      scoreTotal: null,
      latestTimestamp: "2026-01-01T00:00:02.000Z",
    },
  ]);
});

Deno.test("exports modeled fields as JSON and escaped CSV", () => {
  const escaped = event({
    requestId: 'request,"quoted"',
    activityId: "line\nbreak",
    error: "failed, now",
    extra: "not exported",
  } as Partial<TrackingEvent> & { extra: string });
  const csv = trackingEventsToCsv([escaped]);
  assert(csv.startsWith("requestId,kind,timestamp,activityId,stepId,"), "CSV header");
  assert(csv.includes('"request,""quoted"""'), "CSV quotes are escaped");
  assert(csv.includes('"line\nbreak"'), "CSV newlines are quoted");
  assert(csv.includes('"failed, now"'), "CSV commas are quoted");
  assertEquals(JSON.parse(trackingEventsToJson([escaped])), [
    {
      requestId: 'request,"quoted"',
      kind: "path_score",
      timestamp: "2026-01-01T00:00:00.000Z",
      activityId: "line\nbreak",
      stepId: null,
      deltaTimeMs: 10,
      scoreCorrect: 1,
      scoreTotal: 2,
      status: "completed",
      responseStatus: 200,
      error: "failed, now",
    },
  ]);
});
