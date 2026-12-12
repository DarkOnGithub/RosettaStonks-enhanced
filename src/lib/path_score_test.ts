import { DOMParser } from "npm:linkedom@0.18.12";
import {
  installPathScoreHook,
  PathScoreDrainKey,
  PathScoreHookHost,
  PathScoreHookStorage,
  PathScoreLessonCountsStorageKey,
  PathScorePayloadEnabledStorageKey,
  PathScoreToggleEvent,
  PathScorePendingTargetStorageKey,
} from "./path_score.ts";
import { rewritePathScoreXml } from "./path_score_time.ts";

const globalRecord = globalThis as Record<string, unknown>;
globalRecord.DOMParser = DOMParser;

function assert(condition: unknown, message: string): asserts condition {
  if (!condition) throw new Error(message);
}

function assertEquals<T>(actual: T, expected: T): void {
  if (actual !== expected) {
    throw new Error(`Expected ${String(expected)}, got ${String(actual)}`);
  }
}

class MemoryStorage implements PathScoreHookStorage {
  private values = new Map<string, string>();

  getItem(key: string): string | null {
    return this.values.get(key) ?? null;
  }

  setItem(key: string, value: string): void {
    this.values.set(key, value);
  }

  removeItem(key: string): void {
    this.values.delete(key);
  }
}

interface SentRequest {
  url: string;
  body: string;
}

function diagnosticScoreXml(url: string, totalTimeMs = 1000): string {
  const parsed = new URL(url);
  const values = ["course", "unit_index", "lesson_index", "path_type", "occurrence"]
    .map((field) => parsed.searchParams.get(field) ?? "");
  return `<path_scores><path_score><course>${values[0]}</course><unit_index>${values[1]}</unit_index><lesson_index>${values[2]}</lesson_index><path_type>${values[3]}</path_type><occurrence>${values[4]}</occurrence><total_time>${totalTimeMs}</total_time></path_score></path_scores>`;
}

function createHookHost(): {
  host: PathScoreHookHost;
  storage: MemoryStorage;
  requests: SentRequest[];
  diagnosticReads: SentRequest[];
  dispatch(type: string): void;
} {
  const location = {
    href: "https://totale.rosettastone.com/",
    pathname: "/",
  };
  const storage = new MemoryStorage();
  const listeners = new Map<string, () => void>();
  const requests: SentRequest[] = [];
  const diagnosticReads: SentRequest[] = [];
  const diagnosticTotals = new Map<string, number>();
  const setLocation = (url?: string | URL | null): void => {
    if (url === undefined || url === null) return;
    const next = new URL(url, location.href);
    location.href = next.href;
    location.pathname = next.pathname;
  };

  const host: PathScoreHookHost = {
    location,
    sessionStorage: storage,
    history: {
      pushState: (_data, _title, url) => setLocation(url),
      replaceState: (_data, _title, url) => setLocation(url),
    },
    navigator: {
      locks: {
        request: async (_name, callback) => await callback(),
      },
    },
    addEventListener: (type, listener) => listeners.set(type, listener),
    fetch: async (input, init) => {
      const request = input instanceof Request ? input : new Request(input, init);
      const sent = { url: request.url, body: await request.clone().text() };
      const url = new URL(request.url);
      const scopeKey = ["course", "unit_index", "lesson_index", "path_type", "occurrence"]
        .map((field) => url.searchParams.get(field) ?? "")
        .join("|");
      if (request.method === "GET" && url.pathname.endsWith("/path_scores")) {
        diagnosticReads.push(sent);
        return new Response(diagnosticScoreXml(request.url, diagnosticTotals.get(scopeKey) ?? 1000), {
          status: 200,
          headers: { "content-type": "application/xml" },
        });
      }
      requests.push(sent);
      if (url.pathname.endsWith("/path_scores")) {
        const delta = /<delta_time>(\d+)<\/delta_time>/u.exec(sent.body)?.[1];
        if (delta !== undefined) {
          diagnosticTotals.set(scopeKey, (diagnosticTotals.get(scopeKey) ?? 1000) + Number(delta));
        }
      }
      return new Response("ok", { status: 200 });
    },
  };

  return {
    host,
    storage,
    requests,
    diagnosticReads,
    dispatch: (type) => listeners.get(type)?.(),
  };
}

function scoreXml(
  deltaTimeMs: number,
  scoreCorrect: number,
  complete: boolean | null = true,
): string {
  const completionTag = complete === null ? "" : `<complete>${complete}</complete>`;
  return `<path_score>${completionTag}<delta_time>${deltaTimeMs}</delta_time><score_correct>${scoreCorrect}</score_correct><number_of_challenges>4</number_of_challenges></path_score>`;
}

function pathScoreUrl(
  unitIndex: number,
  lessonIndex: number,
  operation: "GET" | "PUT" | "DELETE" = "PUT",
): string {
  return `https://tracking.rosettastone.com/users/user-1/path_scores?course=foundations&unit_index=${unitIndex}&lesson_index=${lessonIndex}&path_type=general&occurrence=1&_method=${operation}`;
}


Deno.test("rewrites only a valid path_score delta_time field", () => {
  const body = scoreXml(1250, 3);
  const rewritten = rewritePathScoreXml(body, 240_000);
  assert(rewritten !== null, "valid XML should be rewritten");
  assert(rewritten.includes("<delta_time>240000</delta_time>"), "bounded target time should be applied");
  assert(rewritten.includes("<score_correct>3</score_correct>"), "score should be preserved");
  assertEquals(rewritePathScoreXml(body, 0), null);
  assertEquals(rewritePathScoreXml("<path_score />", 240_000), null);
  assertEquals(rewritePathScoreXml(body, 480_001), null);
});


Deno.test("read, delete, and unrelated time requests stay unchanged", async () => {
  const { host, storage, requests } = createHookHost();
  installPathScoreHook(host);
  storage.setItem(
    PathScorePendingTargetStorageKey,
    JSON.stringify({
      lessonKey: "lesson-read-only",
      activityId: "3",
      identity: {
        course: "foundations",
        unit_index: "2",
        lesson_index: "1",
        path_type: "general",
        occurrence: "1",
      },
      targetTotalTimeMs: 600_000,
      intentId: "intent-read",
      expiresAt: Date.now() + 60_000,
    }),
  );
  host.history.pushState(null, "", "/course/unit/PATH_3");

  const body = scoreXml(1234, 1, false);
  await host.fetch(pathScoreUrl(2, 1, "GET"), {
    method: "POST",
    body,
  });
  await host.fetch(pathScoreUrl(2, 1, "DELETE"), {
    method: "POST",
    body,
  });
  await host.fetch("https://tracking.rosettastone.com/time", {
    method: "POST",
    body,
  });

  assertEquals(requests.length, 3);
  assertEquals(requests[0].body, body);
  assertEquals(requests[1].body, body);
  assertEquals(requests[2].body, body);
  assertEquals(storage.getItem(PathScoreLessonCountsStorageKey), null);
});

Deno.test("expired timing targets leave normal path_score requests unchanged", async () => {
  const { host, storage, requests } = createHookHost();
  installPathScoreHook(host);
  storage.setItem(
    PathScorePendingTargetStorageKey,
    JSON.stringify({
      lessonKey: "lesson-expired",
      activityId: "4",
      identity: {
        course: "foundations",
        unit_index: "1",
        lesson_index: "3",
        path_type: "general",
        occurrence: "1",
      },
      targetTotalTimeMs: 600_000,
      intentId: "intent-expired",
      expiresAt: Date.now() - 1,
    }),
  );
  host.history.pushState(null, "", "/course/unit/PATH_4");

  const body = scoreXml(1234, 1);
  await host.fetch(pathScoreUrl(1, 3), {
    method: "POST",
    body,
  });
  assertEquals(requests.length, 1);
  assertEquals(requests[0].body, body);
  assertEquals(storage.getItem(PathScoreLessonCountsStorageKey), null);
});

Deno.test("unpaired saves remain native before and after disabling timing", async () => {
  const { host, storage, requests, dispatch } = createHookHost();
  installPathScoreHook(host);
  storage.setItem(PathScorePayloadEnabledStorageKey, "true");
  storage.setItem(
    PathScorePendingTargetStorageKey,
    JSON.stringify({
      lessonKey: "lesson-disabled",
      activityId: "5",
      identity: {
        course: "foundations",
        unit_index: "1",
        lesson_index: "4",
        path_type: "general",
        occurrence: "1",
      },
      targetTotalTimeMs: 600_000,
      intentId: "intent-disabled",
      expiresAt: Date.now() + 60_000,
    }),
  );
  host.history.pushState(null, "", "/course/unit/PATH_5");

  await host.fetch(pathScoreUrl(1, 4), {
    method: "POST",
    body: scoreXml(1000, 1),
  });
  assertEquals(requests.length, 1);
  assertEquals(requests[0].body, scoreXml(1000, 1));
  storage.setItem(PathScorePayloadEnabledStorageKey, "false");
  storage.removeItem(PathScorePendingTargetStorageKey);
  dispatch(PathScoreToggleEvent);
  const normalBody = scoreXml(3000, 3);
  await host.fetch(pathScoreUrl(1, 4), {
    method: "POST",
    body: normalBody,
  });
  assertEquals(requests.length, 2);
  assertEquals(requests[1].body, normalBody);
  assertEquals(storage.getItem(PathScoreLessonCountsStorageKey), null);
});

Deno.test("disabled timing leaves normal requests unchanged", async () => {
  const { host, storage, requests } = createHookHost();
  installPathScoreHook(host);
  storage.setItem(PathScorePayloadEnabledStorageKey, "false");
  host.history.pushState(null, "", "/course/unit/PATH_99");

  const body = scoreXml(1234, 1);
  await host.fetch(pathScoreUrl(1, 5), {
    method: "POST",
    body,
  });
  assertEquals(requests.length, 1);
  assertEquals(requests[0].body, body);
});

Deno.test("drains native step saves and newly queued work only for the bound activity", async () => {
  const { host } = createHookHost();
  const originalFetch = host.fetch;
  const gates = [Promise.withResolvers<void>(), Promise.withResolvers<void>()];
  const otherGate = Promise.withResolvers<void>();
  let count = 0;
  let otherFinished = false;
  host.fetch = async (input, init) => {
    const request = input instanceof Request ? input : new Request(input, init);
    if (new URL(request.url).searchParams.get("unit_index") === "1") {
      await gates[count++].promise;
    } else {
      await otherGate.promise;
      otherFinished = true;
    }
    return await originalFetch(request);
  };
  installPathScoreHook(host);
  const stepUrl = (unit: number): string =>
    pathScoreUrl(unit, 1).replace("/path_scores?", "/path_step_scores?");
  const first = host.fetch(stepUrl(1), { method: "POST", body: "<path_step_score/>" });
  const other = host.fetch(stepUrl(2), { method: "POST", body: "<path_step_score/>" });
  const drain = (host as unknown as Record<string, unknown>)[PathScoreDrainKey] as
    (identity: Record<string, string>) => Promise<void>;
  let drained = false;
  const waiting = drain({
    course: "foundations", unit_index: "1", lesson_index: "1", path_type: "general", occurrence: "1",
  }).then(() => { drained = true; });
  const second = host.fetch(stepUrl(1), { method: "POST", body: "<path_step_score/>" });
  await Promise.resolve();
  assert(!drained, "drain missed a native body still being parsed");
  gates[0].resolve();
  await first;
  assert(!drained, "drain missed a second native save queued while waiting");
  gates[1].resolve();
  await Promise.all([second, waiting]);
  assert(drained && !otherFinished, "drain waited for a different activity");
  otherGate.resolve();
  await other;
});
