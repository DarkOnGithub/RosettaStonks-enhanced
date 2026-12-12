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
    method: "POST",
    operation: "PUT",
    timestamp: "2026-01-01T00:00:00.000Z",
    tabId: 7,
    activityId: "activity-1",
    stepId: null,
    course: "course-1",
    unitIndex: "1",
    lessonIndex: "2",
    pathType: "lesson",
    occurrence: "1",
    complete: true,
    deltaTimeMs: 10,
    scoreCorrect: 1,
    scoreTotal: 2,
    status: "completed",
    responseStatus: 200,
    error: null,
    ...overrides,
  };
}

Deno.test("classifies score reads and writes with completion metadata", () => {
  const pathScore = createTrackingEvent({
    requestId: "abc",
    method: "POST",
    url:
      "https://tracking.example/path_scores?path_media_id=activity-7&path_step_media_id=step-3&_method=PUT",
    timestamp: 1767225600000,
    body:
      "<path_score><complete>true</complete><delta_time>123</delta_time><score_correct>4</score_correct><number_of_challenges>5</number_of_challenges></path_score>",
    tabId: 12,
  });
  assertEquals(pathScore, {
    requestId: "abc",
    kind: "path_score",
    method: "POST",
    operation: "PUT",
    timestamp: "2026-01-01T00:00:00.000Z",
    tabId: 12,
    activityId: "activity-7",
    stepId: "step-3",
    course: null,
    unitIndex: null,
    lessonIndex: null,
    pathType: null,
    occurrence: null,
    complete: true,
    deltaTimeMs: 123,
    scoreCorrect: 4,
    scoreTotal: 5,
    status: "pending",
    responseStatus: null,
    error: null,
  });

  const pathScoreRead = createTrackingEvent({
    requestId: "read",
    method: "POST",
    url: "https://tracking.example/path_scores?course=course-1&_method=GET",
    timestamp: 1767225600000,
    body: null,
  });
  assertEquals(pathScoreRead?.method, "POST");
  assertEquals(pathScoreRead?.operation, "GET");
  assertEquals(pathScoreRead?.complete, null);

  const stepScore = createTrackingEvent({
    requestId: "def",
    method: "GET",
    url: "https://tracking.example/path_step_scores?path_step_media_id=step-8&method=get",
    timestamp: 1767225600000,
    body: "<path_step_score><complete>false</complete></path_step_score>",
  });
  assert(stepScore !== null, "step score should be classified");
  assertEquals(stepScore?.kind, "path_step_score");
  assertEquals(stepScore?.activityId, null);
  assertEquals(stepScore?.stepId, "step-8");
  assertEquals(stepScore?.method, "GET");
  assertEquals(stepScore?.operation, "GET");
  assertEquals(stepScore?.complete, false);
  assertEquals(TrackingDiagnosticsStorageKey, "tracking_diagnostics");
});
Deno.test("uses the native URL tuple without inventing an activity ID", () => {
  const result = createTrackingEvent({
    requestId: "tuple",
    method: "POST",
    tabId: 42,
    url:
      "https://tracking.example/path_scores?course=foundations&unit_index=3&lesson_index=4&path_type=general&occurrence=2&_method=PUT",
    timestamp: 1767225600000,
    body: null,
  });
  assert(result !== null, "tuple request should be classified");
  assertEquals(result?.tabId, 42);
  assertEquals(result?.activityId, null);
  assertEquals(
    {
      course: result?.course,
      unitIndex: result?.unitIndex,
      lessonIndex: result?.lessonIndex,
      pathType: result?.pathType,
      occurrence: result?.occurrence,
    },
    {
      course: "foundations",
      unitIndex: "3",
      lessonIndex: "4",
      pathType: "general",
      occurrence: "2",
    },
  );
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
      course: null,
      unitIndex: null,
      lessonIndex: null,
      pathType: null,
      occurrence: null,
      kind: "path_step_score",
      timestamp: "2026-01-01T00:00:02.000Z",
      deltaTimeMs: null,
      scoreCorrect: null,
      scoreTotal: null,
    }),
    event({
      requestId: "read",
      operation: "GET",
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

Deno.test("groups native tuple writes separately when activity IDs are absent", () => {
  const first = createTrackingEvent({
    requestId: "native-1",
    method: "POST",
    url:
      "https://tracking.example/path_scores?course=foundations&unit_index=1&lesson_index=2&path_type=lesson&occurrence=1&_method=PUT",
    timestamp: 1767225600000,
    body: "<path_score><delta_time>100</delta_time></path_score>",
  });
  const second = createTrackingEvent({
    requestId: "native-2",
    method: "POST",
    url:
      "https://tracking.example/path_scores?course=foundations&unit_index=1&lesson_index=3&path_type=review&occurrence=1&_method=PUT",
    timestamp: 1767225601000,
    body: "<path_score><delta_time>250</delta_time></path_score>",
  });
  assert(first !== null && second !== null, "native writes should be classified");
  const summaries = summarizeTrackingEvents([first, second]);
  assertEquals(
    summaries.map((summary) => [summary.activityId, summary.deltaTimeMs]),
    [
      ['scope:["foundations","1","2","lesson","1"]', 100],
      ['scope:["foundations","1","3","review","1"]', 250],
    ],
  );
});

Deno.test("exports modeled fields as JSON and escaped CSV", () => {
  const escaped = event({
    requestId: 'request,"quoted"',
    activityId: "line\nbreak",
    error: "failed, now",
    extra: "not exported",
  } as Partial<TrackingEvent> & { extra: string });
  const csv = trackingEventsToCsv([escaped]);
  assert(
    csv.startsWith(
      "requestId,kind,method,operation,timestamp,tabId,activityId,stepId,course,unitIndex,lessonIndex,pathType,occurrence,complete,",
    ),
    "CSV header",
  );
  assert(csv.includes('"request,""quoted"""'), "CSV quotes are escaped");
  assert(csv.includes('"line\nbreak"'), "CSV newlines are quoted");
  assert(csv.includes('"failed, now"'), "CSV commas are quoted");
  const verification = {
    activityId: "activity-7",
    lessonKey: "lesson-1",
    timestamp: "2026-01-01T00:00:00.000Z",
    identity: {
      course: "foundations",
      unit_index: "1",
      lesson_index: "2",
      path_type: "general",
      occurrence: "1",
    },
    targetDeltaTimeMs: 647225,
    beforeTotalTimeMs: 0,
    afterTotalTimeMs: 480000,
    observedDeltaTimeMs: 480000,
    otherActivityChanges: [],
    status: "mismatch",
    error: null,
  };
  assertEquals(JSON.parse(trackingEventsToJson([escaped], [verification])), {
    schemaVersion: 2,
    requestLimit: 200,
    requestLogMayBeTruncated: false,
    requests: [
      {
        requestId: 'request,"quoted"',
        kind: "path_score",
        method: "POST",
        operation: "PUT",
        timestamp: "2026-01-01T00:00:00.000Z",
        tabId: 7,
        activityId: "line\nbreak",
        stepId: null,
        course: "course-1",
        unitIndex: "1",
        lessonIndex: "2",
        pathType: "lesson",
        occurrence: "1",
        complete: true,
        deltaTimeMs: 10,
        scoreCorrect: 1,
        scoreTotal: 2,
        status: "completed",
        responseStatus: 200,
        error: "failed, now",
      },
    ],
    verifications: [verification],
    validation: null,
  });

  const oldEvent = {
    requestId: "old",
    kind: "path_score",
    timestamp: "2026-01-01T00:00:00.000Z",
    activityId: null,
    stepId: null,
    deltaTimeMs: null,
    scoreCorrect: null,
    scoreTotal: null,
    status: "pending",
    responseStatus: null,
    error: null,
  } as TrackingEvent;
  const oldRequest = JSON.parse(trackingEventsToJson([oldEvent])).requests[0];
  assertEquals(oldRequest.tabId, null);
  assertEquals(oldRequest.course, null);
  assertEquals(oldRequest.unitIndex, null);
  assertEquals(oldRequest.lessonIndex, null);
  assertEquals(oldRequest.pathType, null);
  assertEquals(oldRequest.occurrence, null);
});

Deno.test("marks a full request window as potentially truncated", () => {
  const requests = Array.from({ length: 200 }, (_, index) =>
    event({ requestId: `request-${index}` })
  );
  const bundle = JSON.parse(trackingEventsToJson(requests)) as {
    requestLogMayBeTruncated: boolean;
  };
  assertEquals(bundle.requestLogMayBeTruncated, true);
});

Deno.test("retains full mismatch verification when request one is evicted", () => {
  let requests: TrackingEvent[] = [];
  for (let index = 0; index < 201; index += 1) {
    requests = upsertTrackingEvent(
      requests,
      event({ requestId: `request-${index}` }),
    );
  }
  assert(!requests.some((request) => request.requestId === "request-0"), "old request should be evicted");
  const verification = {
    activityId: "activity-7",
    lessonKey: "lesson-1",
    timestamp: "2026-01-01T00:00:00.000Z",
    identity: {
      course: "foundations",
      unit_index: "1",
      lesson_index: "2",
      path_type: "general",
      occurrence: "1",
    },
    targetDeltaTimeMs: 647225,
    beforeTotalTimeMs: 0,
    afterTotalTimeMs: 480000,
    observedDeltaTimeMs: 480000,
    otherActivityChanges: [],
    status: "mismatch",
    error: null,
  };
  const bundle = JSON.parse(trackingEventsToJson(requests, [verification])) as {
    verifications: Array<Record<string, unknown>>;
  };
  assertEquals(bundle.verifications[0], verification);
});

Deno.test("exports a failed validation's activity and error without request credentials or URL queries", () => {
  const bundle = JSON.parse(trackingEventsToJson([], [], {
    tabId: 7,
    status: "failed",
    documentUrl: "https://totale.rosettastone.com/course/course-1/PATH_123?token=private-token",
    error: "Saved lesson path score did not contain the requested completion",
    headers: { authorization: "private-token" },
  }));
  assertEquals(bundle.validation, {
    tabId: 7,
    activityId: "123",
    status: "failed",
    error: "Saved lesson path score did not contain the requested completion",
  });
  assert(!JSON.stringify(bundle).includes("private-token"), "validation diagnostics leaked captured credentials");
});
