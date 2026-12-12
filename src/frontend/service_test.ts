import { DOMParser } from "npm:linkedom@0.18.12";
import { Feature, FoundationsService } from "./service.ts";
import { foundationsCourseRequestKey, foundationsTimeRequestKey } from "../lib/env.ts";
import {
  AutomationLeaseStorageKey,
  ValidationLeaseStorageKey,
} from "../lib/activity_automation.ts";
import { PathScoreDrainKey, PathScorePayloadEnabledStorageKey, PathScorePendingTargetStorageKey } from "../lib/path_score.ts";
import type { Request } from "../lib/request.ts";
import { setupValidationListener } from "../worker/validation.ts";
import { ValidationJobMessageType, type ValidationJobStatus } from "../lib/validation_job.ts";

const pageUrl = "https://totale.rosettastone.com/course/course-1/unit/1/PATH_123";
const trackingUrl = "https://tracking.rosettastone.com/users/user-1/path_step_scores?course=course-1&unit_index=1&lesson_index=2&path_type=general&occurrence=1&method=get";
const stepScores = `<path_step_scores>
  <path_step_score><path_step_media_id>step-1</path_step_media_id><complete>false</complete><score_correct>2</score_correct><score_incorrect>1</score_incorrect><score_skipped>0</score_skipped><number_of_challenges>2</number_of_challenges></path_step_score>
  <path_step_score><path_step_media_id>step-2</path_step_media_id><complete>true</complete><score_correct>3</score_correct><score_incorrect>0</score_incorrect><score_skipped>1</score_skipped><number_of_challenges>3</number_of_challenges></path_step_score>
</path_step_scores>`;
const pathScores = `<path_scores>
  <path_score><course>other-course</course><unit_index>1</unit_index><lesson_index>2</lesson_index><path_type>general</path_type><occurrence>1</occurrence><path_media_id>wrong-course</path_media_id><score_correct>99</score_correct><number_of_challenges>99</number_of_challenges></path_score>
  <path_score><course>course-1</course><unit_index>9</unit_index><lesson_index>2</lesson_index><path_type>general</path_type><occurrence>1</occurrence><path_media_id>wrong-unit</path_media_id><score_correct>99</score_correct><number_of_challenges>99</number_of_challenges></path_score>
  <path_score><course>course-1</course><unit_index>1</unit_index><lesson_index>2</lesson_index><path_type>general</path_type><occurrence>1</occurrence><path_media_id>lesson-1</path_media_id><version>7</version><is_lagged_review_path>false</is_lagged_review_path><complete>false</complete><score_correct>2</score_correct><score_incorrect>4</score_incorrect><score_skipped>1</score_skipped><number_of_challenges>5</number_of_challenges><total_time>12345</total_time><created_at>old</created_at><updated_at>old</updated_at></path_score>
</path_scores>`;

interface Call { url: string; init: RequestInit }
interface Backend {
  steps: string;
  scores: string;
  tab: { id: number; url: string };
  capturedUrl: string;
  calls: Call[];
  reloads: number[];
  reloadError?: Error;
  delays: number[];
  pageStorage: Map<string, string>;
  timingGate: Promise<void>;
  lockRequested: PromiseWithResolvers<void>;
  locksAvailable: boolean;
  activeTab?: { id: number; url: string };
  statuses: ValidationJobStatus[];
  terminal: PromiseWithResolvers<ValidationJobStatus>;
  beforeFetch?: (call: Call) => Response | undefined;
}

function assert(condition: unknown, message: string): asserts condition {
  if (!condition) throw new Error(message);
}
function capturedRequest(backend: Backend): Request {
  return {
    tabId: backend.tab.id,
    requestId: "lesson",
    method: "GET",
    url: trackingUrl,
    documentUrl: backend.capturedUrl,
    headers: { "X-Rosetta-Stone-Session-Key": "test-token" },
    body: null,
    timestamp: new Date(),
  };
}

function capturedTimeRequest(backend: Backend): Request {
  return {
    ...capturedRequest(backend),
    requestId: "time",
    method: "POST",
    url: trackingUrl.replace("/path_step_scores?", "/path_scores?").replace("method=get", "method=put"),
    body: `<path_score><course>course-1</course><unit_index>1</unit_index><lesson_index>2</lesson_index><path_type>general</path_type><occurrence>1</occurrence><path_media_id>lesson-1</path_media_id></path_score>`,
  };
}

async function withBackend(run: (backend: Backend, service: FoundationsService) => Promise<void>): Promise<void> {
  const saved = new Map<string, PropertyDescriptor | undefined>();
  function install(name: string, value: unknown): void {
    saved.set(name, Object.getOwnPropertyDescriptor(globalThis, name));
    Object.defineProperty(globalThis, name, { value, writable: true, configurable: true });
  }
  const backend: Backend = {
    steps: stepScores, scores: pathScores,
    tab: { id: 1, url: pageUrl }, capturedUrl: pageUrl,
    calls: [], reloads: [], delays: [],
    pageStorage: new Map([[PathScorePayloadEnabledStorageKey, "true"], [PathScorePendingTargetStorageKey, "pending"]]),
    timingGate: Promise.resolve(), lockRequested: Promise.withResolvers<void>(), locksAvailable: true,
    statuses: [], terminal: Promise.withResolvers<ValidationJobStatus>(),
  };
  const values = new Map<string, unknown>();
  let messageListener: (message: unknown, sender: unknown, respond: (response: unknown) => void) => unknown;
  install(PathScoreDrainKey, undefined);
  install("DOMParser", undefined);
  install("XMLSerializer", undefined);
  install("location", new URL(pageUrl));
  install("sessionStorage", {
    getItem: (key: string) => backend.pageStorage.get(key) ?? null,
    setItem: (key: string, value: string) => backend.pageStorage.set(key, value),
    removeItem: (key: string) => backend.pageStorage.delete(key),
  });
  install("dispatchEvent", () => true);
  install("navigator", {
    get locks() {
      if (!backend.locksAvailable) return undefined;
      return {
        async request(_name: string, callback: () => unknown): Promise<unknown> {
          backend.lockRequested.resolve();
          await backend.timingGate;
          return await callback();
        },
      };
    },
  });
  install("setTimeout", (callback: () => void, delay: number): number => {
    backend.delays.push(delay);
    queueMicrotask(callback);
    return 0;
  });
  let service: FoundationsService;
  install("browser", {
    storage: { session: {
      get: async (key: string) => {
        const value = key === foundationsCourseRequestKey(1)
          ? capturedRequest(backend)
          : key === foundationsTimeRequestKey(1)
          ? capturedTimeRequest(backend)
          : values.get(key);
        return { [key]: value };
      },
      set: async (items: Record<string, unknown>) => {
        for (const [key, value] of Object.entries(items)) {
          values.set(key, value);
          const status = value as ValidationJobStatus;
          if (status.status === undefined) continue;
          backend.statuses.push(status);
          if (status.status !== "running") backend.terminal.resolve(status);
        }
      },
    } },
    runtime: {
      onMessage: { addListener: (listener: typeof messageListener) => { messageListener = listener; } },
      sendMessage: (message: unknown) => {
        const { promise, resolve } = Promise.withResolvers<unknown>();
        messageListener(message, {}, resolve);
        return promise;
      },
    },
    tabs: {
      query: async () => [backend.activeTab ?? backend.tab],
      get: async (id: number) => {
        assert(id === backend.tab.id, "queried a different tab");
        return backend.tab;
      },
      reload: async (id: number) => {
        backend.reloads.push(id);
        if (backend.reloadError !== undefined) throw backend.reloadError;
      },
    },
    scripting: {
      executeScript: async (options: { func: (...args: unknown[]) => unknown; args: unknown[] }) => {
        const serialized = new Function(`return (${options.func.toString()})`)();
        return [{ result: await serialized(...options.args) }];
      },
    },
  });
  install("fetch", async (url: string, init: RequestInit = {}): Promise<Response> => {
    const call = { url, init };
    backend.calls.push(call);
    const intercepted = backend.beforeFetch?.(call);
    if (intercepted !== undefined) return intercepted;

    const requestUrl = new URL(url);
    const isStep = requestUrl.pathname.endsWith("/path_step_scores");
    const virtualMethod =
      requestUrl.searchParams.get("_method") ??
      requestUrl.searchParams.get("method");
    if (init.method === "GET") {
      assert(virtualMethod === "get", "read did not use native lowercase virtual GET");
      return new Response(isStep ? backend.steps : backend.scores);
    }

    assert(init.method === "POST", "validation used an unexpected HTTP method");
    assert(virtualMethod === "put", "write did not use native lowercase virtual PUT");
    const body = new DOMParser().parseFromString(String(init.body), "text/xml");
    if (isStep) {
      const current = new DOMParser().parseFromString(backend.steps, "text/xml");
      const id = requestUrl.searchParams.get("path_step_media_id");
      const step = Array.from(current.getElementsByTagName("path_step_score"))
        .find((element) => element.querySelector("path_step_media_id")?.textContent === id);
      assert(step !== undefined, "saved an unrelated question score");
      step.replaceWith(body.documentElement);
      backend.steps = current.toString();
    } else {
      const current = new DOMParser().parseFromString(backend.scores, "text/xml");
      const score = Array.from(current.getElementsByTagName("path_score"))
        .find((element) => element.querySelector("path_media_id")?.textContent === "lesson-1");
      assert(score !== undefined, "selected score was lost");
      const savedTime = score.querySelector("total_time")!;
      body.documentElement.appendChild(savedTime);
      for (const delta of body.querySelectorAll("delta_time")) delta.remove();
      score.replaceWith(body.documentElement);
      backend.scores = current.toString();
    }
    return new Response("<html/>", { headers: { "content-type": "text/html" } });
  });
  try {
    setupValidationListener();
    service = new FoundationsService();
    await run(backend, service);
  } finally {
    for (const [name, descriptor] of saved) {
      if (descriptor === undefined) Reflect.deleteProperty(globalThis, name);
      else Object.defineProperty(globalThis, name, descriptor);
    }
  }
}

async function expectFailure(operation: Promise<void>, message: string): Promise<void> {
  let error: unknown;
  try { await operation; } catch (caught) { error = caught; }
  assert(error instanceof Error && error.message.includes(message), `expected failure containing "${message}", got ${String(error)}`);
}

Deno.test("validates exact activity without browser DOM globals, with zero time and native readback", async () => {
  await withBackend(async (backend, service) => {
    await service.validateCapturedRequest(capturedRequest(backend));
    const writes = backend.calls.filter((call) => call.init.method === "POST");
    assert(writes.length === 3, "expected two changed steps and one aggregate");
    const aggregate = writes[2];
    const body = String(aggregate.init.body);
    for (const expected of ["<complete>true</complete>", "<score_correct>5</score_correct>", "<score_incorrect>0</score_incorrect>", "<score_skipped>0</score_skipped>", "<delta_time>0</delta_time>", "<version>7</version>"]) {
      assert(body.includes(expected), `aggregate missing ${expected}`);
    }
    assert(!body.includes("total_time") && !body.includes("created_at"), "sent response-only fields");
    assert(!backend.scores.includes("delta_time"), "fixture incorrectly echoes a write-only field");
    assert(backend.scores.includes("<total_time>12345</total_time>"), "validation changed recorded time");
    assert(backend.scores.includes("<path_media_id>wrong-unit</path_media_id><score_correct>99</score_correct>"), "modified another activity");
    assert(backend.reloads.join() === "1", "saved page was not reloaded");
    assert(backend.delays.join() === "1000,1000", "validation writes were not paced");
    assert(backend.pageStorage.get(PathScorePayloadEnabledStorageKey) === "false", "timing remained armed after validation");
    assert(!backend.pageStorage.has(ValidationLeaseStorageKey), "validation lease survived success");
    assert(!backend.pageStorage.has(PathScorePendingTargetStorageKey), "pending target survived validation");
    for (const call of backend.calls) {
      assert((call.init.headers as Record<string, string>)["X-Rosetta-Stone-Session-Key"] === "test-token", "lost native authentication");
      if (call.init.method === "GET") assert(call.init.cache === "no-store", "readback could use cached scores");
    }
  });
});

Deno.test("validation waits for pending timing before reading or disarming", async () => {
  await withBackend(async (backend, service) => {
    const timing = Promise.withResolvers<void>();
    backend.timingGate = timing.promise;
    const validation = service.validateCapturedRequest(capturedRequest(backend));
    await backend.lockRequested.promise;
    const lease = backend.pageStorage.get(ValidationLeaseStorageKey);
    assert(lease !== undefined, "manual validation did not reserve the page before draining");
    const reservation = JSON.parse(lease) as { documentUrl: string; identity: { course: string }; nonce: string };
    assert(reservation.nonce !== "" && reservation.documentUrl === pageUrl && reservation.identity.course === "course-1", "validation lease was not bound to its activity");
    assert(backend.calls.length === 0, "validation read before timing settled");
    assert(backend.pageStorage.get(PathScorePayloadEnabledStorageKey) === "true", "aborted the pending timing batch");
    timing.resolve();
    await validation;
    assert(backend.reloads.join() === "1", "validation did not finish after timing settled");
  });
});

Deno.test("automation blocks validation before timing or score requests", async () => {
  await withBackend(async (backend, service) => {
    backend.pageStorage.set(AutomationLeaseStorageKey, "true");
    await expectFailure(
      service.validateCapturedRequest(capturedRequest(backend)),
      "automation is active",
    );
    assert(backend.calls.length === 0, "validation read or wrote while automation was active");
    assert(backend.pageStorage.get(PathScorePayloadEnabledStorageKey) === "true", "drained timing while automation was active");
    assert(backend.pageStorage.has(PathScorePendingTargetStorageKey), "removed pending timing while automation was active");
    assert(backend.pageStorage.get(AutomationLeaseStorageKey) === "true", "removed the automation lease");
    assert(!backend.pageStorage.has(ValidationLeaseStorageKey), "claimed a validation lease during automation");
  });
});

Deno.test("manual time save reserves activity writes normally", async () => {
  await withBackend(async (backend, service) => {
    await service.addTime(new Date(5));
    assert(backend.calls.length === 1, "manual time save did not send its request");
    assert(backend.calls[0].init.method === "POST", "manual time save used an unexpected method");
    assert(String(backend.calls[0].init.body).includes("<delta_time>5</delta_time>"), "manual time save lost its requested duration");
    assert(!backend.pageStorage.has(ValidationLeaseStorageKey), "manual time save left its reservation active");
  });
});

Deno.test("automation blocks legacy manual time writes", async () => {
  await withBackend(async (backend, service) => {
    backend.pageStorage.set(AutomationLeaseStorageKey, "true");
    await expectFailure(service.addTime(new Date(5)), "automation is active");
    assert(backend.calls.length === 0, "manual time write ran during automation");
    assert(backend.pageStorage.get(AutomationLeaseStorageKey) === "true", "removed the automation lease");
    assert(!backend.pageStorage.has(ValidationLeaseStorageKey), "claimed a manual write reservation during automation");
  });
});

Deno.test("failed validation releases only its own activity nonce", async () => {
  await withBackend(async (backend, service) => {
    let replacement: string | undefined;
    backend.beforeFetch = ({ init }) => {
      if (init.method !== "GET") return undefined;
      const current = backend.pageStorage.get(ValidationLeaseStorageKey);
      assert(current !== undefined, "validation read scores before reserving");
      const reservation = JSON.parse(current) as { documentUrl: string; identity: { course: string }; nonce: string };
      assert(reservation.nonce !== "" && reservation.documentUrl === pageUrl && reservation.identity.course === "course-1", "reservation omitted its nonce or activity binding");
      replacement = JSON.stringify({ nonce: "another-owner", documentUrl: pageUrl, identity: reservation.identity });
      backend.pageStorage.set(ValidationLeaseStorageKey, replacement);
      return new Response("", { status: 500 });
    };
    await expectFailure(
      service.validateCapturedRequest(capturedRequest(backend)),
      "HTTP 500",
    );
    assert(replacement !== undefined && backend.pageStorage.get(ValidationLeaseStorageKey) === replacement, "released a reservation owned by another operation");
  });
});

Deno.test("validation releases its page reservation when reload fails", async () => {
  await withBackend(async (backend, service) => {
    backend.reloadError = new Error("refresh failed");
    await expectFailure(
      service.validateCapturedRequest(capturedRequest(backend)),
      "refresh failed",
    );
    assert(backend.reloads.join() === "1", "did not attempt the final refresh");
    assert(!backend.pageStorage.has(ValidationLeaseStorageKey), "validation lease survived a failed refresh");
  });
});

Deno.test("validation rejects unavailable locking and stale captured documents without writes", async () => {
  await withBackend(async (backend, service) => {
    backend.locksAvailable = false;
    await expectFailure(service.validateCapturedRequest(capturedRequest(backend)), "safely finish");
    assert(backend.calls.length === 0, "wrote without timing coordination");
    backend.locksAvailable = true;
    backend.capturedUrl = "https://totale.rosettastone.com/course/course-1/unit/1/PATH_999";
    assert(!await service.isFeatureReady(Feature.ValidateLesson), "accepted stale capture");
    await expectFailure(service.validateLesson(), "No lesson tracking request");
    assert(backend.calls.length === 0, "stale capture triggered requests");
  });
});

Deno.test("validation stops on failed step save or failed step readback", async () => {
  for (const failure of [
    { status: 500, body: "", message: "HTTP 500", writes: 1 },
    { status: 200, body: "", message: "Saved question scores", writes: 2 },
    { status: 200, body: "<html/>", message: "Saved question scores", writes: 2 },
    {
      status: 200,
      body: "<errors><error>step score rejected</error></errors>",
      message: "step score rejected",
      writes: 1,
    },
  ]) {
    await withBackend(async (backend, service) => {
      backend.beforeFetch = ({ url, init }) =>
        init.method === "POST" && url.includes("path_step_scores")
          ? new Response(failure.body, { status: failure.status })
          : undefined;
      await expectFailure(service.validateCapturedRequest(capturedRequest(backend)), failure.message);
      const writes = backend.calls.filter((call) => call.init.method === "POST");
      assert(writes.length === failure.writes, "retried a question save");
      assert(writes.every((call) => call.url.includes("path_step_scores")), "aggregated after a question save failure");
      assert(backend.reloads.length === 0, "reported failed validation as complete");
      assert(!backend.pageStorage.has(ValidationLeaseStorageKey), "validation lease survived failed step validation");
    });
  }
});

Deno.test("validation reports aggregate failures without retry or successful refresh", async () => {
  for (const failure of [
    { status: 500, body: "", message: "HTTP 500" },
    { status: 200, body: "", message: "requested completion" },
    { status: 200, body: "<html/>", message: "requested completion" },
    {
      status: 200,
      body: "<errors><error>aggregate score rejected</error></errors>",
      message: "aggregate score rejected",
    },
  ]) {
    await withBackend(async (backend, service) => {
      backend.beforeFetch = ({ url, init }) =>
        init.method === "POST" && new URL(url).pathname.endsWith("/path_scores")
          ? new Response(failure.body, { status: failure.status })
          : undefined;
      await expectFailure(service.validateCapturedRequest(capturedRequest(backend)), failure.message);
      assert(backend.calls.filter((call) => call.init.method === "POST" && new URL(call.url).pathname.endsWith("/path_scores")).length === 1, "retried aggregate");
      assert(backend.reloads.length === 0, "refreshed as though completion was verified");
      assert(!backend.pageStorage.has(ValidationLeaseStorageKey), "validation lease survived failed aggregate validation");
    });
  }
});


Deno.test("validation rejects missing, malformed, duplicate, foreign, or incomplete question data before writes", async () => {
  for (const steps of [
    "<path_step_scores />",
    "<path_step_scores><path_step_score>",
    stepScores.replace("<number_of_challenges>2", "<number_of_challenges>invalid"),
    stepScores.replace("step-2", "step-1"),
    stepScores.replace("<path_step_score>", "<path_step_score><course>other-course</course>"),
    stepScores.replace("<number_of_challenges>3", "<number_of_challenges>2"),
  ]) {
    await withBackend(async (backend, service) => {
      backend.steps = steps;
      await expectFailure(service.validateCapturedRequest(capturedRequest(backend)), "");
      assert(backend.calls.every((call) => call.init.method === "GET"), "invalid question data caused score writes");
    });
  }
});

Deno.test("validation aborts further writes when the bound tab navigates", async () => {
  await withBackend(async (backend, service) => {
    backend.beforeFetch = ({ init }) => {
      if (init.method === "POST") backend.tab.url = "https://totale.rosettastone.com/course/course-1/unit/1/PATH_999";
      return undefined;
    };
    await expectFailure(service.validateCapturedRequest(capturedRequest(backend)), "activity changed");
    assert(backend.calls.filter((call) => call.init.method === "POST").length === 1, "continued writing after navigation");
    assert(backend.reloads.length === 0, "reloaded a different page");
    assert(!backend.pageStorage.has(ValidationLeaseStorageKey), "validation lease survived navigation");
  });
});

Deno.test("already-completed steps still complete an incomplete aggregate", async () => {
  await withBackend(async (backend, service) => {
    backend.steps = stepScores
      .replace("<complete>false</complete>", "<complete>true</complete>")
      .replace("<score_incorrect>1</score_incorrect>", "<score_incorrect>0</score_incorrect>")
      .replace("<score_skipped>1</score_skipped>", "<score_skipped>0</score_skipped>");
    await service.validateCapturedRequest(capturedRequest(backend));
    const writes = backend.calls.filter((call) => call.init.method === "POST");
    assert(writes.length === 1, "rewrote completed steps or skipped the aggregate");
    assert(new URL(writes[0].url).searchParams.get("_method") === "put", "aggregate used the wrong virtual method");
    assert(backend.delays.length === 0, "paced a validation with no step writes");
    assert(backend.reloads.join() === "1", "did not reload after aggregate completion");
  });
});

Deno.test("already consistent validation does not rewrite scores", async () => {
  await withBackend(async (backend, service) => {
    await service.validateCapturedRequest(capturedRequest(backend));
    backend.calls.length = 0;
    backend.reloads.length = 0;
    await service.validateCapturedRequest(capturedRequest(backend));
    assert(backend.calls.every((call) => call.init.method === "GET"), "rewrote already complete scores");
    assert(backend.reloads.join() === "1", "did not refresh already saved completion");
  });
});

Deno.test("accepted validation survives popup closure, deduplicates clicks, and refreshes the bound home page", async () => {
  await withBackend(async (backend, service) => {
    const timing = Promise.withResolvers<void>();
    backend.timingGate = timing.promise;
    await service.validateLesson();
    await backend.lockRequested.promise;
    assert(backend.calls.length === 0, "accepted job bypassed pending timing");
    await service.validateLesson();
    assert(backend.statuses.filter((status) => status.status === "running").length === 1, "duplicate click started another job");
    backend.pageStorage.delete(PathScorePendingTargetStorageKey);
    backend.tab.url = "https://totale.rosettastone.com/";
    (globalThis as Record<string, unknown>).location = new URL(backend.tab.url);
    backend.activeTab = { id: 2, url: "https://totale.rosettastone.com/course/other/PATH_999" };
    (browser.runtime as unknown as Record<string, unknown>).sendMessage = () => {
      throw new Error("popup response channel closed");
    };
    timing.resolve();
    const result = await backend.terminal.promise;
    assert(result.status === "succeeded", result.error ?? "background validation did not complete");
    assert(backend.reloads.join() === "1", "reloaded a newly active tab instead of the bound home page");
    assert(backend.calls.filter((call) => call.init.method === "POST").length === 3, "duplicated or omitted validation writes");
    assert(backend.scores.includes("<complete>true</complete>"), "main-page aggregate remained incomplete");
    assert(backend.scores.includes("<total_time>12345</total_time>"), "validation changed recorded time");
    assert(!JSON.stringify(backend.statuses).includes("test-token"), "job status leaked captured credentials");
  });
});

Deno.test("background validation persists an aggregate no-op as failure instead of successful completion", async () => {
  await withBackend(async (backend, service) => {
    backend.beforeFetch = ({ url, init }) =>
      init.method === "POST" && new URL(url).pathname.endsWith("/path_scores")
        ? new Response("")
        : undefined;
    await service.validateLesson();
    const result = await backend.terminal.promise;
    assert(result.status === "failed" && result.error?.includes("requested completion"), "lost the background readback failure");
    assert(backend.reloads.length === 0, "reloaded after an unpersisted main-page completion");
    assert(backend.calls.filter((call) => call.init.method === "POST" && new URL(call.url).pathname.endsWith("/path_scores")).length === 1, "retried an uncertain aggregate");
  });
});

Deno.test("worker rejects a stale request snapshot without account writes", async () => {
  await withBackend(async (backend) => {
    const response = await browser.runtime.sendMessage({
      type: ValidationJobMessageType, tabId: 1, requestId: "stale-request", documentUrl: pageUrl,
    }) as { accepted: boolean; error?: string };
    assert(!response.accepted && response.error?.includes("no longer matches"), "accepted a different captured request");
    assert(backend.calls.length === 0 && backend.reloads.length === 0, "stale intent touched the account");
  });
});

Deno.test("validation drains old native work without deleting a new preparation made on home", async () => {
  await withBackend(async (backend, service) => {
    const entered = Promise.withResolvers<void>();
    const release = Promise.withResolvers<void>();
    (globalThis as Record<string, unknown>)[PathScoreDrainKey] = async () => {
      entered.resolve();
      await release.promise;
    };
    const validation = service.validateCapturedRequest(capturedRequest(backend));
    await entered.promise;
    backend.tab.url = "https://totale.rosettastone.com/";
    (globalThis as Record<string, unknown>).location = new URL(backend.tab.url);
    const nextTarget = JSON.stringify({ identity: { course: "course-2" } });
    backend.pageStorage.set(PathScorePendingTargetStorageKey, nextTarget);
    release.resolve();
    await validation;
    assert(backend.pageStorage.get(PathScorePendingTargetStorageKey) === nextTarget, "deleted the newly prepared activity");
    assert(backend.pageStorage.get(PathScorePayloadEnabledStorageKey) === "true", "disabled another preparation");
    assert(backend.reloads.join() === "1" && backend.scores.includes("<complete>true</complete>"), "did not finish the original bound activity");
  });
});

Deno.test("a different activity cannot be mistaken for a duplicate background job", async () => {
  await withBackend(async (backend, service) => {
    const gate = Promise.withResolvers<void>();
    backend.timingGate = gate.promise;
    await service.validateLesson();
    await backend.lockRequested.promise;
    backend.tab.url = "https://totale.rosettastone.com/course/course-1/unit/1/PATH_999";
    backend.capturedUrl = backend.tab.url;
    (globalThis as Record<string, unknown>).location = new URL(backend.tab.url);
    await expectFailure(service.validateLesson(), "already running for another activity");
    gate.resolve();
    const result = await backend.terminal.promise;
    assert(result.status === "failed" && result.documentUrl === pageUrl, "rebound the pending job to another activity");
    assert(backend.calls.length === 0 && backend.reloads.length === 0, "wrote or refreshed a different activity");
  });
});

Deno.test("worker XML serialization preserves native typed score fields", async () => {
  await withBackend(async (backend, service) => {
    backend.steps = backend.steps.replaceAll("<score_skipped>", '<score_skipped type="fmcp">');
    await service.validateLesson();
    const result = await backend.terminal.promise;
    assert(result.status === "succeeded", result.error ?? "worker validation failed");
    const stepWrites = backend.calls.filter(call => call.init.method === "POST" && call.url.includes("path_step_scores"));
    for (const { init } of stepWrites) {
      const body = new DOMParser().parseFromString(String(init.body), "text/xml");
      assert(body.querySelector("score_skipped")?.getAttribute("type") === "fmcp", "lost the native score field type");
      assert(body.querySelector("score_skipped")?.textContent === "0", "failed to reset the native skipped score");
    }
    assert(backend.reloads.join() === "1" && backend.scores.includes("<total_time>12345</total_time>"), "worker did not verify completion with unchanged time");
  });
});
