import {
  calculatePerActivityDeltaTimeMs,
  installPathScoreHook,
  PathScoreHookHost,
  PathScoreHookStorage,
  PathScoreLessonCountsStorageKey,
  PathScorePayloadEnabledStorageKey,
  PathScoreToggleEvent,
  PathScorePendingTargetStorageKey,
  rewritePathScoreXml,
} from "./path_score.ts";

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

function createHookHost(): {
  host: PathScoreHookHost;
  storage: MemoryStorage;
  requests: SentRequest[];
  dispatch(type: string): void;
} {
  const location = {
    href: "https://totale.rosettastone.com/",
    pathname: "/",
  };
  const storage = new MemoryStorage();
  const listeners = new Map<string, () => void>();
  const requests: SentRequest[] = [];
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
    addEventListener: (type, listener) => listeners.set(type, listener),
    fetch: async (input, init) => {
      const request = input instanceof Request ? input : new Request(input, init);
      requests.push({ url: request.url, body: await request.clone().text() });
      return new Response("ok", { status: 200 });
    },
  };

  return { host, storage, requests, dispatch: (type) => listeners.get(type)?.() };
}

function scoreXml(deltaTimeMs: number, scoreCorrect: number): string {
  return `<path_score><delta_time>${deltaTimeMs}</delta_time><score_correct>${scoreCorrect}</score_correct><number_of_challenges>4</number_of_challenges></path_score>`;
}

Deno.test("splits lesson estimates into a bounded per-activity target", () => {
  assertEquals(calculatePerActivityDeltaTimeMs([5, 10, 15], 0.95), 570_000);
  assertEquals(calculatePerActivityDeltaTimeMs([5, 10, 15], 1.05), 630_000);
  assertEquals(calculatePerActivityDeltaTimeMs([], 1), null);
  assertEquals(calculatePerActivityDeltaTimeMs([5, 10], 1.06), null);
  assertEquals(calculatePerActivityDeltaTimeMs([5, 0], 1), null);
});

Deno.test("rewrites only a valid path_score delta_time field", () => {
  const body = scoreXml(1250, 3);
  const rewritten = rewritePathScoreXml(body, 600_000);
  assert(rewritten !== null, "valid XML should be rewritten");
  assert(rewritten.includes("<delta_time>600000</delta_time>"), "target time should be applied");
  assert(rewritten.includes("<score_correct>3</score_correct>"), "score should be preserved");
  assertEquals(rewritePathScoreXml(body, 0), null);
  assertEquals(rewritePathScoreXml("<path_score />", 600_000), null);
});

Deno.test("sends one modified path_score immediately and reuses its response", async () => {
  const { host, storage, requests } = createHookHost();
  installPathScoreHook(host);
  storage.setItem(PathScorePayloadEnabledStorageKey, "true");
  storage.setItem(
    PathScorePendingTargetStorageKey,
    JSON.stringify({
      lessonKey: "lesson-1",
      deltaTimeMs: 600_000,
      expiresAt: Date.now() + 60_000,
    }),
  );
  host.history.pushState(null, "", "/course/unit/PATH_A");

  const firstResponse = await host.fetch(
    "https://tracking.rosettastone.com/path_scores",
    {
      method: "POST",
      body: scoreXml(1000, 1),
    },
  );
  assertEquals(await firstResponse.text(), "ok");
  assertEquals(requests.length, 1);
  assert(
    requests[0].body.includes("<delta_time>600000</delta_time>"),
    "time should be modified",
  );
  assert(
    requests[0].body.includes("<score_correct>1</score_correct>"),
    "score should be preserved",
  );

  const duplicateResponse = await host.fetch(
    "https://tracking.rosettastone.com/path_scores",
    {
      method: "POST",
      body: scoreXml(2000, 2),
    },
  );
  assertEquals(await duplicateResponse.text(), "ok");
  assertEquals(requests.length, 1);

  host.history.pushState(null, "", "/course/unit/PATH_B");
  host.history.pushState(null, "", "/course/unit/PATH_A");
  const revisitedResponse = await host.fetch(
    "https://tracking.rosettastone.com/path_scores",
    {
      method: "POST",
      body: scoreXml(3000, 4),
    },
  );
  assertEquals(await revisitedResponse.text(), "ok");
  assertEquals(requests.length, 1);

  await host.fetch("https://tracking.rosettastone.com/path_step_scores", {
    method: "POST",
    body: "step-score",
  });
  assertEquals(requests.length, 2);
  assertEquals(requests[1].body, "step-score");

  const counts = JSON.parse(
    storage.getItem(PathScoreLessonCountsStorageKey) ?? "{}",
  ) as Record<string, number>;
  assertEquals(counts["lesson-1"], 1);
});

Deno.test("expired timing targets leave normal path_score requests unchanged", async () => {
  const { host, storage, requests } = createHookHost();
  installPathScoreHook(host);
  storage.setItem(PathScorePayloadEnabledStorageKey, "true");
  storage.setItem(
    PathScorePendingTargetStorageKey,
    JSON.stringify({
      lessonKey: "lesson-expired",
      deltaTimeMs: 600_000,
      expiresAt: Date.now() - 1,
    }),
  );
  host.history.pushState(null, "", "/course/unit/PATH_EXPIRED");

  const body = scoreXml(1234, 1);
  await host.fetch("https://tracking.rosettastone.com/path_scores", {
    method: "POST",
    body,
  });
  assertEquals(requests.length, 1);
  assertEquals(requests[0].body, body);
  assertEquals(storage.getItem(PathScoreLessonCountsStorageKey), null);
});

Deno.test("disabling timing restores normal score requests", async () => {
  const { host, storage, requests, dispatch } = createHookHost();
  installPathScoreHook(host);
  storage.setItem(PathScorePayloadEnabledStorageKey, "true");
  storage.setItem(
    PathScorePendingTargetStorageKey,
    JSON.stringify({
      lessonKey: "lesson-disabled",
      deltaTimeMs: 600_000,
      expiresAt: Date.now() + 60_000,
    }),
  );
  host.history.pushState(null, "", "/course/unit/PATH_DISABLED");

  await host.fetch("https://tracking.rosettastone.com/path_scores", {
    method: "POST",
    body: scoreXml(1000, 1),
  });
  assertEquals(requests.length, 1);
  assert(
    requests[0].body.includes("<delta_time>600000</delta_time>"),
    "enabled request should be modified",
  );

  storage.setItem(PathScorePayloadEnabledStorageKey, "false");
  storage.removeItem(PathScorePendingTargetStorageKey);
  dispatch(PathScoreToggleEvent);
  const normalBody = scoreXml(3000, 3);
  await host.fetch("https://tracking.rosettastone.com/path_scores", {
    method: "POST",
    body: normalBody,
  });
  assertEquals(requests.length, 2);
  assertEquals(requests[1].body, normalBody);
  assertEquals(
    storage.getItem(PathScoreLessonCountsStorageKey),
    JSON.stringify({ "lesson-disabled": 1 }),
  );
});

Deno.test("disabled timing leaves normal requests unchanged", async () => {
  const { host, storage, requests } = createHookHost();
  installPathScoreHook(host);
  storage.setItem(PathScorePayloadEnabledStorageKey, "false");
  host.history.pushState(null, "", "/course/unit/PATH_NORMAL");

  const body = scoreXml(1234, 1);
  await host.fetch("https://tracking.rosettastone.com/path_scores", {
    method: "POST",
    body,
  });
  assertEquals(requests.length, 1);
  assertEquals(requests[0].body, body);
});
