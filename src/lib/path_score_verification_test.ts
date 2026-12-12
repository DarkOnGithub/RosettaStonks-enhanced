import { DOMParser } from "npm:linkedom@0.18.12";
import {
  PathScoreVerificationStorageKey,
  createPathScoreDistributionState,
  verifyPathScoreWrite,
  type PathScoreVerification,
  type PathScoreVerificationStorage,
} from "./path_score_verification.ts";

(globalThis as Record<string, unknown>).DOMParser = DOMParser;

class MemoryStorage implements PathScoreVerificationStorage {
  private values = new Map<string, string>();

  getItem(key: string): string | null {
    return this.values.get(key) ?? null;
  }

  setItem(key: string, value: string): void {
    this.values.set(key, value);
  }
}

const writeUrl = "https://tracking.rosettastone.com/users/user-1/path_scores?course=foundations&unit_index=1&lesson_index=2&path_type=general&occurrence=1&_method=PUT";
const identityXml = (total: number | null, otherTotal: number | null = 7): string => {
  const target = total === null ? "" : `<total_time>${total}</total_time>`;
  const other = otherTotal === null ? "" : `<total_time>${otherTotal}</total_time>`;
  return `<path_scores><path_score><course>foundations</course><unit_index>1</unit_index><lesson_index>3</lesson_index><path_type>general</path_type><occurrence>1</occurrence>${other}</path_score><path_score><course>foundations</course><unit_index>1</unit_index><lesson_index>2</lesson_index><path_type>general</path_type><occurrence>1</occurrence><number_of_challenges>1</number_of_challenges><score_correct>0</score_correct><score_incorrect>0</score_incorrect><score_skipped>0</score_skipped>${target}</path_score></path_scores>`;
};

function readVerification(storage: MemoryStorage): PathScoreVerification {
  const raw = storage.getItem(PathScoreVerificationStorageKey);
  if (raw === null) throw new Error("verification was not recorded");
  const records = JSON.parse(raw) as PathScoreVerification[];
  const result = records.at(-1);
  if (!result) throw new Error("verification was not recorded");
  return result;
}

function request(): Request {
  return new Request(writeUrl, {
    method: "POST",
    headers: { authorization: "Bearer token" },
    body: "<path_score><number_of_challenges>1</number_of_challenges><score_correct>1</score_correct><score_incorrect>0</score_incorrect><score_skipped>0</score_skipped><delta_time>1000</delta_time></path_score>",
  });
}

Deno.test("verifies selected delta while ignoring unchanged other activities", async () => {
  const storage = new MemoryStorage();
  const calls: Request[] = [];
  const response = await verifyPathScoreWrite({
    request: request(),
    activityId: "activity-1",
    lessonKey: "lesson-1",
    targetTotalTimeMs: 1_000,
    distribution: createPathScoreDistributionState(),
    exercise: { stepId: "step-1", completedChallenges: 1, totalChallenges: 1, activityTotalChallenges: 1 },
    storage,
    fetch: async (input) => {
      const current = input instanceof Request ? input : new Request(input);
      calls.push(current);
      if (current.method === "GET") {
        return new Response(identityXml(calls.length === 1 ? 1000 : 2000), { status: 200 });
      }
      return new Response("ok", { status: 200 });
    },
  });
  if (response.status !== 200) throw new Error("write response was not forwarded");
  if (calls.length !== 3 || calls[0].method !== "GET" || calls[1].method !== "POST" || calls[2].method !== "GET") {
    throw new Error("expected baseline, one write, and after reads");
  }
  const readUrl = new URL(calls[0].url);
  if (readUrl.searchParams.get("_method") !== "GET" || calls[0].cache !== "no-store") {
    throw new Error("diagnostic GET was not normalized");
  }
  const verification = readVerification(storage);
  if (verification.status !== "verified" || verification.observedDeltaTimeMs !== 1_000) {
    throw new Error("expected verified target delta");
  }
  if (verification.otherActivityChanges.length !== 0) {
    throw new Error("unchanged other activity was treated as changed");
  }
});

Deno.test("records mismatches and changed other activities", async () => {
  const storage = new MemoryStorage();
  let reads = 0;
  await verifyPathScoreWrite({
    request: request(),
    activityId: "activity-1",
    lessonKey: "lesson-1",
    targetTotalTimeMs: 1_000,
    distribution: createPathScoreDistributionState(),
    exercise: { stepId: "step-1", completedChallenges: 1, totalChallenges: 1, activityTotalChallenges: 1 },
    storage,
    fetch: async (input) => {
      const current = input instanceof Request ? input : new Request(input);
      if (current.method === "GET") {
        reads += 1;
        return new Response(identityXml(reads === 1 ? 1000 : 2000, reads === 1 ? 7 : 9), { status: 200 });
      }
      return new Response("ok", { status: 200 });
    },
  });
  const verification = readVerification(storage);
  if (verification.status !== "mismatch" || verification.otherActivityChanges.length !== 1) {
    throw new Error("expected mismatch from another changed activity");
  }
});

Deno.test("does not verify an incorrect saved increase even when other totals are unchanged", async () => {
  const storage = new MemoryStorage();
  await verifyPathScoreWrite({
    request: request(),
    activityId: "activity-1",
    lessonKey: "lesson-1",
    targetTotalTimeMs: 1_000,
    distribution: createPathScoreDistributionState(),
    exercise: { stepId: "step-1", completedChallenges: 1, totalChallenges: 1, activityTotalChallenges: 1 },
    storage,
    fetch: async (input) => {
      const current = input instanceof Request ? input : new Request(input);
      if (current.method === "GET") {
        return new Response(identityXml(1000), { status: 200 });
      }
      return new Response("ok", { status: 200 });
    },
  });
  const result = readVerification(storage);
  if (result.status !== "mismatch" || result.observedDeltaTimeMs !== 0) {
    throw new Error("HTTP 200 without a stored time increase was treated as verified");
  }
});

Deno.test("records unavailable reads but still sends one write", async () => {
  const storage = new MemoryStorage();
  let writes = 0;
  let reads = 0;
  await verifyPathScoreWrite({
    request: request(),
    activityId: "activity-1",
    lessonKey: "lesson-1",
    targetTotalTimeMs: 1_000,
    distribution: createPathScoreDistributionState(),
    exercise: { stepId: "step-1", completedChallenges: 1, totalChallenges: 1, activityTotalChallenges: 1 },
    storage,
    fetch: async (input) => {
      const current = input instanceof Request ? input : new Request(input);
      if (current.method === "GET") {
        reads += 1;
        throw new Error("offline");
      }
      writes += 1;
      return new Response("ok", { status: 200 });
    },
  });
  if (writes !== 1 || reads !== 1) throw new Error("failed baseline should stop verification reads but preserve the native write");
  if (readVerification(storage).status !== "unavailable") throw new Error("read failure was not unavailable");
});

Deno.test("treats missing totals as unavailable", async () => {
  for (const [beforeTotal, afterTotal, beforeOther, afterOther] of [
    [null, 2000, 7, 7],
    [1000, 2000, null, 7],
  ] as const) {
    const storage = new MemoryStorage();
    let reads = 0;
    await verifyPathScoreWrite({
      request: request(),
      activityId: "activity-1",
      lessonKey: "lesson-1",
      targetTotalTimeMs: 1_000,
      distribution: createPathScoreDistributionState(),
      exercise: { stepId: "step-1", completedChallenges: 1, totalChallenges: 1, activityTotalChallenges: 1 },
      storage,
      fetch: async (input) => {
        const current = input instanceof Request ? input : new Request(input);
        if (current.method === "GET") {
          reads += 1;
          return new Response(
            identityXml(reads === 1 ? beforeTotal : afterTotal, reads === 1 ? beforeOther : afterOther),
            { status: 200 },
          );
        }
        return new Response("ok", { status: 200 });
      },
    });
    if (readVerification(storage).status !== "unavailable") {
      throw new Error("missing total was treated as verified");
    }
  }
});

Deno.test("records failed writes and does not claim verification", async () => {
  const storage = new MemoryStorage();
  let writes = 0;
  let reads = 0;
  const response = await verifyPathScoreWrite({
    request: request(),
    activityId: "activity-1",
    lessonKey: "lesson-1",
    targetTotalTimeMs: 1_000,
    distribution: createPathScoreDistributionState(),
    exercise: { stepId: "step-1", completedChallenges: 1, totalChallenges: 1, activityTotalChallenges: 1 },
    storage,
    fetch: async (input) => {
      const current = input instanceof Request ? input : new Request(input);
      if (current.method === "GET") {
        reads += 1;
        return new Response(identityXml(1000), { status: 200 });
      }
      writes += 1;
      return new Response("no", { status: 500 });
    },
  });
  if (response.status !== 500 || writes !== 1 || reads !== 1) throw new Error("failed write was not forwarded");
  if (readVerification(storage).status !== "failed") throw new Error("failed write was verified");
});

Deno.test("preserves write network errors without retrying", async () => {
  const storage = new MemoryStorage();
  const networkError = new Error("write connection lost");
  let writes = 0;
  let caught: unknown;
  try {
    await verifyPathScoreWrite({
      request: request(),
      activityId: "activity-1",
      lessonKey: "lesson-1",
      targetTotalTimeMs: 1_000,
      distribution: createPathScoreDistributionState(),
      exercise: { stepId: "step-1", completedChallenges: 1, totalChallenges: 1, activityTotalChallenges: 1 },
      storage,
      fetch: async (input) => {
        const current = input instanceof Request ? input : new Request(input);
        if (current.method === "GET") return new Response(identityXml(1000));
        writes++;
        throw networkError;
      },
    });
  } catch (error) {
    caught = error;
  }
  if (caught !== networkError || writes !== 1 || readVerification(storage).status !== "failed") {
    throw new Error("write error was swallowed, retried, or marked verified");
  }
});

Deno.test("bounds verification history at fifty records", async () => {
  const storage = new MemoryStorage();
  for (let index = 0; index < 55; index += 1) {
    await verifyPathScoreWrite({
      request: request(),
      activityId: `activity-${index}`,
      lessonKey: "lesson-1",
      targetTotalTimeMs: 1_000,
      distribution: createPathScoreDistributionState(),
      exercise: { stepId: "step-1", completedChallenges: 1, totalChallenges: 1, activityTotalChallenges: 1 },
      storage,
      fetch: async (input) => {
        const current = input instanceof Request ? input : new Request(input);
        if (current.method === "GET") return new Response(identityXml(1000), { status: 200 });
        return new Response("ok", { status: 200 });
      },
    });
  }
  const raw = storage.getItem(PathScoreVerificationStorageKey);
  if (raw === null || (JSON.parse(raw) as unknown[]).length !== 50) throw new Error("history was not bounded");
});
