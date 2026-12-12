import { setupListeners } from "./request.ts";
import {
  foundationsCourseRequestKey,
  foundationsTimeRequestKey,
  FoundationsTimeRequestKey,
} from "../lib/env.ts";
import { TrackingDiagnosticsStorageKey, type TrackingEvent } from "../lib/diagnostics.ts";

type Details = Record<string, unknown>;

interface ListenerEvent {
  addListener(listener: (details: Details) => unknown, ...args: unknown[]): void;
  dispatch(details: Details): Promise<void>;
}

function listenerEvent(): ListenerEvent {
  const listeners: Array<(details: Details) => unknown> = [];
  return {
    addListener(listener: (details: Details) => unknown): void {
      listeners.push(listener);
    },
    async dispatch(details: Details): Promise<void> {
      await Promise.all(listeners.map((listener) => listener(details)));
    },
  };
}

function rawChunk(value: string): ArrayBuffer {
  return new TextEncoder().encode(value).buffer;
}

Deno.test("captures scoped native requests with full bodies and headers", async () => {
  const oldBrowser = (globalThis as Record<string, unknown>).browser;
  const oldChrome = (globalThis as Record<string, unknown>).chrome;
  const beforeRequest = listenerEvent();
  const beforeHeaders = listenerEvent();
  const completed = listenerEvent();
  const failed = listenerEvent();
  const values = new Map<string, unknown>();
  const tabs = new Map<number, string>([
    [1, "https://totale.rosettastone.com/course/one/PATH_ONE"],
    [2, "https://totale.rosettastone.com/course/two/PATH_TWO"],
  ]);
  (globalThis as Record<string, unknown>).browser = {
    storage: {
      session: {
        get: async (key: string) => ({ [key]: values.get(key) }),
        set: async (items: Record<string, unknown>) => {
          for (const [key, value] of Object.entries(items)) values.set(key, value);
        },
      },
    },
    tabs: {
      get: async (tabId: number) => ({ id: tabId, url: tabs.get(tabId) }),
    },
    webRequest: {
      onBeforeRequest: beforeRequest,
      onBeforeSendHeaders: beforeHeaders,
      onCompleted: completed,
      onErrorOccurred: failed,
    },
  };
  (globalThis as Record<string, unknown>).chrome = {
    declarativeNetRequest: { updateDynamicRules: async () => {} },
  };

  try {
    setupListeners();
    const body = "<path_score><score_correct>1</score_correct></path_score>";
    await beforeRequest.dispatch({
      requestId: "time-1",
      tabId: 1,
      method: "post",
      url: "https://tracking.rosettastone.com/path_scores?course=one&unit_index=1&lesson_index=1&path_type=lesson&occurrence=1&_method=put",
      requestBody: { raw: [{ bytes: rawChunk(body.slice(0, 17)) }, { bytes: rawChunk(body.slice(17)) }] },
      headers: { authorization: "initial" },
      timeStamp: Date.now(),
    });
    await beforeRequest.dispatch({
      requestId: "course-2",
      tabId: 2,
      method: "GET",
      url: "https://tracking.rosettastone.com/path_step_scores?course=two&unit_index=2&lesson_index=2&path_type=lesson&occurrence=1&_method=GET",
      requestBody: { raw: [] },
      headers: { authorization: "tab-two" },
      documentUrl: tabs.get(2),
      timeStamp: Date.now(),
    });
    await beforeHeaders.dispatch({
      requestId: "course-2", tabId: 1,
      url: "https://tracking.rosettastone.com/path_step_scores?course=two&unit_index=2&lesson_index=2&path_type=lesson&occurrence=1&_method=GET",
      headers: { authorization: "wrong-tab" },
    });
    if (values.has(foundationsCourseRequestKey(2))) throw new Error("bound headers from a different tab");
    await beforeHeaders.dispatch({
      requestId: "course-2",
      tabId: 2,
      url: "https://tracking.rosettastone.com/path_step_scores?course=two&unit_index=2&lesson_index=2&path_type=lesson&occurrence=1&_method=GET",
      headers: { authorization: "native-two" },
    });
    await beforeHeaders.dispatch({
      requestId: "time-1",
      tabId: 1,
      url: "https://tracking.rosettastone.com/path_scores?course=one&unit_index=1&lesson_index=1&path_type=lesson&occurrence=1&_method=put",
      headers: { authorization: "native-one" },
    });

    const time = values.get(foundationsTimeRequestKey(1)) as {
      method: string;
      body: string;
      headers: Record<string, string>;
      documentUrl?: string;
    } | undefined;
    if (time?.method !== "POST") throw new Error("native method was not normalized");
    if (time.body !== body) throw new Error("multi-chunk request body was truncated");
    if (time.headers.authorization !== "native-one") throw new Error("native auth header was not bound");
    if (time.documentUrl !== tabs.get(1)) throw new Error("tab URL fallback was not captured");

    const course = values.get(foundationsCourseRequestKey(2)) as {
      headers: Record<string, string>;
    } | undefined;
    if (course?.headers.authorization !== "native-two") throw new Error("interleaved tab request was lost");

    await completed.dispatch({ requestId: "time-1" });
    await beforeHeaders.dispatch({
      requestId: "time-1",
      tabId: 1,
      url: "https://tracking.rosettastone.com/path_scores?course=one&unit_index=1&lesson_index=1&path_type=lesson&occurrence=1&_method=put",
      headers: { authorization: "late" },
    });
    if (values.get(FoundationsTimeRequestKey) !== undefined) {
      throw new Error("completed request leaked into the legacy key");
    }
    const failedUrl = "https://tracking.rosettastone.com/path_scores?_method=PUT";
    await beforeRequest.dispatch({
      requestId: "failed-time", tabId: 1, method: "POST", url: failedUrl,
      requestBody: { raw: [{ bytes: rawChunk(body) }] }, headers: {},
    });
    await failed.dispatch({
      requestId: "failed-time", tabId: 1, method: "POST", url: failedUrl, error: "ERR_ABORTED",
    });
    await beforeHeaders.dispatch({
      requestId: "failed-time", tabId: 1, url: failedUrl, headers: { authorization: "late-failed" },
    });
    const retained = values.get(foundationsTimeRequestKey(1)) as { headers: Record<string, string> };
    if (retained.headers.authorization !== "native-one") throw new Error("failed request was captured after cleanup");
  } finally {
    (globalThis as Record<string, unknown>).browser = oldBrowser;
    (globalThis as Record<string, unknown>).chrome = oldChrome;
  }
});

Deno.test("logs extension validation requests without replacing native activity captures", async () => {
  const oldBrowser = (globalThis as Record<string, unknown>).browser;
  const oldChrome = (globalThis as Record<string, unknown>).chrome;
  const beforeRequest = listenerEvent();
  const beforeHeaders = listenerEvent();
  const completed = listenerEvent();
  const nativeRequest = { requestId: "native-time" };
  const values = new Map<string, unknown>([[foundationsTimeRequestKey(1), nativeRequest]]);
  const logged = Promise.withResolvers<TrackingEvent>();
  (globalThis as Record<string, unknown>).browser = {
    storage: { session: {
      get: async (key: string) => ({ [key]: values.get(key) }),
      set: async (items: Record<string, unknown>) => {
        for (const [key, value] of Object.entries(items)) {
          values.set(key, value);
          if (key !== TrackingDiagnosticsStorageKey) continue;
          const event = (value as TrackingEvent[]).find(
            (event) => event.requestId === "validation" && event.status === "completed",
          );
          if (event !== undefined) logged.resolve(event);
        }
      },
    } },
    tabs: { get: async () => ({ id: 1, url: "https://totale.rosettastone.com/course/one/PATH_123" }) },
    webRequest: {
      onBeforeRequest: beforeRequest,
      onBeforeSendHeaders: beforeHeaders,
      onCompleted: completed,
      onErrorOccurred: listenerEvent(),
    },
  };
  (globalThis as Record<string, unknown>).chrome = {
    declarativeNetRequest: { updateDynamicRules: async () => {} },
  };
  try {
    setupListeners();
    const url = "https://tracking.rosettastone.com/path_scores?course=one&unit_index=1&lesson_index=1&path_type=lesson&occurrence=1&_method=put";
    await beforeRequest.dispatch({
      requestId: "validation", tabId: -1, method: "POST", url,
      requestBody: { raw: [{ bytes: rawChunk("<path_score><complete>true</complete><delta_time>0</delta_time><score_correct>5</score_correct><number_of_challenges>5</number_of_challenges></path_score>") }] },
      headers: { authorization: "secret-token" },
    });
    await beforeHeaders.dispatch({
      requestId: "validation", tabId: -1, method: "POST", url,
      headers: { authorization: "secret-token" },
    });
    await completed.dispatch({ requestId: "validation", statusCode: 200 });
    const event = await logged.promise;
    if (event.tabId !== -1 || event.responseStatus !== 200 || event.deltaTimeMs !== 0 ||
      event.complete !== true || event.scoreCorrect !== 5 || event.lessonIndex !== "1") {
      throw new Error("validation completion was not captured accurately");
    }
    if (JSON.stringify(event).includes("secret-token")) throw new Error("diagnostics exposed credentials");
    if (values.get(foundationsTimeRequestKey(1)) !== nativeRequest ||
      values.has(foundationsTimeRequestKey(-1))) {
      throw new Error("extension validation replaced a native activity capture");
    }
  } finally {
    (globalThis as Record<string, unknown>).browser = oldBrowser;
    (globalThis as Record<string, unknown>).chrome = oldChrome;
  }
});
