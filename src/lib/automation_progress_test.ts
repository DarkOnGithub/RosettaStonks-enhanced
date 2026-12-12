import type { AutomationStatus } from "./activity_automation.ts";
import {
  nextAutomationSession,
  queuedWaitMs,
  readAutomationSession,
  summarizeAutomationProgress,
} from "./automation_progress.ts";

function assertEquals(actual: unknown, expected: unknown, message: string): void {
  if (JSON.stringify(actual) !== JSON.stringify(expected)) {
    throw new Error(`${message}: expected ${JSON.stringify(expected)}, got ${JSON.stringify(actual)}`);
  }
}

function status(state: AutomationStatus["state"], overrides: Partial<AutomationStatus> = {}): AutomationStatus {
  return {
    state, documentUrl: "https://totale.rosettastone.com/course/c/PATH_1", activityId: "1",
    exerciseIndex: 1, exerciseCount: 3, stepId: "s", elapsedMs: 0, durationMs: 0,
    targetTotalTimeMs: 600_000, recordedTimeMs: 0, remainingMs: 0, error: null, ...overrides,
  };
}

Deno.test("a queue keeps one session across completed hand-overs and closes on the last result", () => {
  let session = nextAutomationSession(null, status("running"), false, 1_000);
  assertEquals(session, { startedAt: 1_000, endedAt: null }, "an active run opens a session");
  session = nextAutomationSession(session, status("completed"), true, 5_000);
  assertEquals(session, { startedAt: 1_000, endedAt: null }, "a completion with queued work keeps it open");
  session = nextAutomationSession(session, status("running"), false, 6_000);
  assertEquals(session, { startedAt: 1_000, endedAt: null }, "the next queued run continues it");
  session = nextAutomationSession(session, status("completed"), false, 9_000);
  assertEquals(session, { startedAt: 1_000, endedAt: 9_000 }, "the final completion closes it");
  session = nextAutomationSession(session, status("running"), false, 20_000);
  assertEquals(session, { startedAt: 20_000, endedAt: null }, "a later run starts a fresh session");
  assertEquals(nextAutomationSession(session, status("stopped"), true, 21_000), { startedAt: 20_000, endedAt: 21_000 },
    "a stop closes the session even if queue storage has not been cleared yet");
});

Deno.test("progress sums the live activity wait with queued waits and ignores pauses for remaining time", () => {
  const queue = [{ title: "A", waitMs: 120_000 }, { title: "B", waitMs: 60_000 }];
  const running = summarizeAutomationProgress(
    status("running", { durationMs: 300_000, elapsedMs: 100_000 }), queue, { startedAt: 0, endedAt: null }, 400_000,
  );
  assertEquals(running, {
    activityRemainingMs: 200_000, queueRemainingMs: 180_000, totalRemainingMs: 380_000, sessionElapsedMs: 400_000,
  }, "running totals");
  const unread = summarizeAutomationProgress(status("saving", { recordedTimeMs: null }), queue, null, 0);
  assertEquals(unread.totalRemainingMs, null, "an unread baseline leaves the total unknown");
  const done = summarizeAutomationProgress(status("completed"), [], { startedAt: 0, endedAt: 50_000 }, 90_000);
  assertEquals([done.totalRemainingMs, done.sessionElapsedMs], [0, 50_000], "a closed session stops counting");
});

Deno.test("queued waits fall back to the full target and damaged sessions are ignored", () => {
  assertEquals(queuedWaitMs({ targetTotalTimeMs: 600_000 }), 600_000, "missing planned wait");
  assertEquals(queuedWaitMs({ targetTotalTimeMs: 600_000, expectedWaitMs: 0 }), 0, "zero planned wait");
  assertEquals(queuedWaitMs({ targetTotalTimeMs: 600_000, expectedWaitMs: -5 }), 600_000, "negative planned wait");
  assertEquals(readAutomationSession("{"), null, "invalid JSON");
  assertEquals(readAutomationSession(JSON.stringify({ startedAt: 1, endedAt: "x" })), null, "invalid end");
});
