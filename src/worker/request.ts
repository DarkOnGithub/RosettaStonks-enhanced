import {
  BeforeSendHeadersParams,
  FoundationsTimeRequestKey,
  FoundationsCourseRequestKey,
  FoundationsRequestFilter,
  BeforeSendRequestParams,
  FluencyBuilderRequestFilter,
  FluencyBuilderTimeRequestKey,
} from "../lib/env.ts";

import {
  createTrackingEvent,
  TrackingDiagnosticsStorageKey,
  upsertTrackingEvent,
} from "../lib/diagnostics.ts";
import type { TrackingEvent } from "../lib/diagnostics.ts";

interface BeforeSendRequestRequest {
  requestId: string;

  // Headers for firefox
  requestHeaders: Array<{ name: string; value: string }> | undefined;

  // Headers for chrome
  headers: any | undefined;

  requestBody: any;
  timeStamp: number;
}

interface BeforeSendHeaderRequest {
  requestId: string;

  // Headers for firefox
  requestHeaders: Array<{ name: string; value: string }> | undefined;

  // Headers for chrome
  headers: any | undefined;
  tabId: number;
}

function storeRequest(key: string): (req: Request) => void {
  return async (req: Request) => {
    const slice: any = {};
    slice[key] = req;
    console.debug(`Storing request at "${key}"`, req);
    await browser.storage.session.set(slice);
  };
}

function requestFromObject(req: BeforeSendRequestRequest): Request {
  let body: string | null = null;
  if (req.requestBody != null) {
    body = new TextDecoder().decode(req.requestBody.raw[0].bytes);
  }
  const headers: any = {};

  if (req.requestHeaders !== undefined)
    req.requestHeaders.forEach(({ name, value }) => (headers[name] = value));
  else if (req.headers !== undefined)
    Object.entries(req.headers).forEach(
      ([name, value]) => (headers[name] = value),
    );

  let timestamp: Date;
  if (req.timeStamp != null) timestamp = new Date(req.timeStamp);
  else timestamp = new Date();
  return {
    ...(req as any),
    body,
    timestamp,
    headers,
  };
}

export interface RequestFilter {
  filter: (details: Request) => boolean;
  onMatched: (request: Request) => Promise<void>;
}

const foundationsTimeRequest: RequestFilter = {
  filter: (details: Request) => {
    if (details.method !== "POST" || details.tabId === -1) return false;
    const url = URL.parse(details.url);
    return url?.pathname?.endsWith("path_scores") || false;
  },
  onMatched: storeRequest(FoundationsTimeRequestKey),
};

const foundationsCourseRequest: RequestFilter = {
  filter: (details: Request) => {
    if (details.method !== "GET" || details.tabId === -1) return false;
    const url = URL.parse(details.url);
    return url?.pathname?.endsWith("path_step_scores") || false;
  },
  onMatched: storeRequest(FoundationsCourseRequestKey),
};

const fluencyBuilderTimeRequest: RequestFilter = {
  filter: (details: Request) => {
    if (
      details.method !== "POST" ||
      details.body === null ||
      details.tabId === -1
    )
      return false;
    const url = URL.parse(details.url);
    if (url?.pathname !== "/graphql") return false;

    const body = JSON.parse(details.body);
    return body.operationName === "AddProgress";
  },
  onMatched: storeRequest(FluencyBuilderTimeRequestKey),
};

function setupRequestListeners(
  urlFilters: { urls: string[] },
  filters: Array<RequestFilter>,
): void {
  const requestBuffers: Array<Request | null> = new Array(filters.length);

  browser.webRequest.onBeforeRequest.addListener(
    (details: BeforeSendRequestRequest) => {
      for (let i = 0; i < filters.length; i++) {
        const req = requestFromObject(details);
        if (filters[i].filter(req)) requestBuffers[i] = req;
      }
    },
    urlFilters,
    BeforeSendRequestParams,
  );

  browser.webRequest.onBeforeSendHeaders.addListener(
    async (details: BeforeSendHeaderRequest) => {
      for (let i = 0; i < requestBuffers.length; i++) {
        const req = requestBuffers[i];
        if (req?.requestId !== details.requestId) continue;

        if (details.requestHeaders !== undefined)
          details.requestHeaders.forEach(
            ({ name, value }) => (req.headers[name] = value),
          );
        else if (details.headers !== undefined)
          Object.entries(details.headers).forEach(
            ([name, value]) => (req.headers[name] = value),
          );

        await filters[i].onMatched(req);
        requestBuffers[i] = null;
      }
    },
    urlFilters,
    BeforeSendHeadersParams,
  );
}

interface TrackingRequestDetails {
  requestId: string;
  url: string;
  method: string;
  tabId: number;
  timeStamp?: number;
  requestBody?: {
    raw?: Array<{ bytes?: ArrayBuffer }>;
  };
  statusCode?: number;
  error?: string;
}

function setupDiagnosticsListeners(): void {
  const pending = new Map<string, TrackingEvent>();
  let writes = Promise.resolve();

  const persist = (event: TrackingEvent): void => {
    writes = writes.then(async () => {
      const stored = await browser.storage.session.get(
        TrackingDiagnosticsStorageKey,
      );
      const events = stored[TrackingDiagnosticsStorageKey];
      await browser.storage.session.set({
        [TrackingDiagnosticsStorageKey]: upsertTrackingEvent(
          Array.isArray(events) ? events : [],
          event,
        ),
      });
    }).catch((error: unknown) => {
      console.error("Unable to store tracking diagnostics", error);
    });
  };

  browser.webRequest.onBeforeRequest.addListener(
    (details: TrackingRequestDetails) => {
      if (typeof details.tabId !== "number" || details.tabId < 0) return;

      const bytes = details.requestBody?.raw?.find(
        (part: { bytes?: ArrayBuffer }) => part.bytes,
      )?.bytes;
      const body = bytes ? new TextDecoder().decode(bytes) : null;
      const event = createTrackingEvent({
        requestId: details.requestId,
        url: details.url,
        method: details.method,
        timestamp: details.timeStamp ?? Date.now(),
        body,
      });
      if (event === null) return;

      pending.set(event.requestId, event);
      persist(event);
    },
    FoundationsRequestFilter,
    BeforeSendRequestParams,
  );

  const finishRequest = (
    details: TrackingRequestDetails,
    status: "completed" | "failed",
    responseStatus: number | null,
    error: string | null,
  ): void => {
    const event = pending.get(details.requestId);
    if (event === undefined) return;

    persist({
      ...event,
      status,
      responseStatus,
      error,
    });
    pending.delete(details.requestId);
  };

  browser.webRequest.onCompleted.addListener(
    (details: TrackingRequestDetails) =>
      finishRequest(details, "completed", details.statusCode ?? null, null),
    FoundationsRequestFilter,
  );
  browser.webRequest.onErrorOccurred.addListener(
    (details: TrackingRequestDetails) =>
      finishRequest(details, "failed", null, details.error ?? null),
    FoundationsRequestFilter,
  );
}

export function setupListeners(): void {
  setupDiagnosticsListeners();
  setupRequestListeners(FoundationsRequestFilter, [
    foundationsTimeRequest,
    foundationsCourseRequest,
  ]);

  setupRequestListeners(FluencyBuilderRequestFilter, [
    fluencyBuilderTimeRequest,
  ]);

  if (navigator.userAgent.indexOf("Firefox") === -1) {
    chrome.declarativeNetRequest.updateDynamicRules({
      removeRuleIds: [1],
      addRules: [
        {
          id: 1,
          priority: 1,
          action: {
            type: "modifyHeaders" as any,
            requestHeaders: [
              {
                header: "Origin",
                operation: "set" as any,
                value: "https://tracking.rosettastone.com/",
              },
            ],
          },
          condition: {
            urlFilter: "https://tracking.rosettastone.com/*",
            resourceTypes: ["xmlhttprequest" as any],
            excludedInitiatorDomains: [
              "totale.rosettastone.com",
              "learn.rosettastone.com",
            ] as any,
          },
        },
      ],
    });
  } else {
    browser.webRequest.onBeforeSendHeaders.addListener(
      async (details: BeforeSendHeaderRequest) => {
        if (details.method !== "POST" || details.tabId !== -1) return details;

        if (details.requestHeaders != null) {
          for (let i = 0; i < details.requestHeaders.length; ++i) {
            if (details.requestHeaders[i].name === "Origin") {
              details.requestHeaders.splice(i, 1);
              break;
            }
          }
          details.requestHeaders.push({
            name: "Origin",
            value: "https://tracking.rosettastone.com/",
          });
          return { requestHeaders: details.requestHeaders };
        }
        return details;
      },
      FoundationsRequestFilter,
      ["requestHeaders", "blocking"],
    );
  }
}
