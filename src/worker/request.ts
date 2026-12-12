import {
  BeforeSendHeadersParams,
  foundationsTimeRequestKey,
  foundationsCourseRequestKey,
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
import type { Request } from "../lib/request.ts";

interface BeforeSendRequestRequest {
  requestId: string;
  url: string;
  documentUrl?: string;
  method: string;
  tabId: number;
  // Headers for firefox
  requestHeaders: Array<{ name: string; value: string }> | undefined;

  // Headers for chrome
  headers: Record<string, string> | undefined;

  requestBody?: {
    raw?: Array<{ bytes?: ArrayBuffer }>;
  };
  timeStamp?: number;
}

interface BeforeSendHeaderRequest {
  requestId: string;
  url?: string;
  method?: string;

  // Headers for firefox
  requestHeaders: Array<{ name: string; value: string }> | undefined;

  // Headers for chrome
  headers: Record<string, string> | undefined;
  tabId: number;
}

function requestOperation(urlString: string, method: string): string | null {
  try {
    const url = new URL(urlString);
    return (
      url.searchParams.get("_method") ??
      url.searchParams.get("method") ??
      method
    ).toUpperCase();
  } catch {
    return null;
  }
}

function isFoundationsPath(
  urlString: string,
  path: "path_scores" | "path_step_scores",
): boolean {
  try {
    const url = new URL(urlString);
    return (
      url.hostname === "tracking.rosettastone.com" &&
      new RegExp(`/${path}/?$`).test(url.pathname)
    );
  } catch {
    return false;
  }
}

function storeRequest(key: string): (req: Request) => Promise<void> {
  return async (req: Request) => {
    const slice: Record<string, Request> = { [key]: req };
    console.debug(`Storing request at "${key}"`, req);
    await browser.storage.session.set(slice);
  };
}

function decodeRawBody(
  raw: Array<{ bytes?: ArrayBuffer }> | undefined,
): string | null {
  if (raw === undefined) return null;
  const decoder = new TextDecoder();
  let body = "";
  let foundBytes = false;
  for (const part of raw) {
    if (part.bytes === undefined) continue;
    foundBytes = true;
    body += decoder.decode(part.bytes, { stream: true });
  }
  if (!foundBytes) return null;
  return body + decoder.decode();
}
function requestFromObject(req: BeforeSendRequestRequest): Request {
  const body = decodeRawBody(req.requestBody?.raw);
  const headers: Record<string, string> = {};

  if (req.requestHeaders !== undefined) {
    req.requestHeaders.forEach(({ name, value }) => (headers[name] = value));
  } else if (req.headers !== undefined) {
    Object.entries(req.headers).forEach(
      ([name, value]) => (headers[name] = value),
    );
  }

  return {
    tabId: req.tabId,
    requestId: req.requestId,
    method: req.method.toUpperCase() as Request["method"],
    url: req.url,
    documentUrl: req.documentUrl,
    headers,
    body,
    timestamp: new Date(req.timeStamp ?? Date.now()),
  };
}
async function ensureDocumentUrl(req: Request): Promise<boolean> {
  if (typeof req.documentUrl === "string") return true;
  try {
    const tab = await browser.tabs.get(req.tabId);
    if (typeof tab.url !== "string") return false;
    req.documentUrl = tab.url;
    return true;
  } catch {
    return false;
  }
}

export interface RequestFilter {
  filter: (details: Request) => boolean;
  onMatched: (request: Request) => Promise<void>;
}

const foundationsTimeRequest: RequestFilter = {
  filter: (details: Request) =>
    details.method === "POST" &&
    details.tabId !== -1 &&
    isFoundationsPath(details.url, "path_scores") &&
    ["POST", "PUT"].includes(requestOperation(details.url, details.method) ?? ""),
  onMatched: (req) =>
    storeRequest(foundationsTimeRequestKey(req.tabId))(req),
};

const foundationsCourseRequest: RequestFilter = {
  filter: (details: Request) =>
    ["GET", "POST"].includes(details.method) &&
    details.tabId !== -1 &&
    isFoundationsPath(details.url, "path_step_scores") &&
    requestOperation(details.url, details.method) === "GET",
  onMatched: (req) =>
    storeRequest(foundationsCourseRequestKey(req.tabId))(req),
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
  const requestBuffers: Array<Map<string, Request>> = filters.map(
    () => new Map<string, Request>(),
  );

  browser.webRequest.onBeforeRequest.addListener(
    (details: BeforeSendRequestRequest) => {
      const req = requestFromObject(details);
      let matched = false;
      for (let i = 0; i < filters.length; i++) {
        if (filters[i].filter(req)) {
          matched = true;
          requestBuffers[i].set(req.requestId, req);
        }
      }
      if (matched && req.documentUrl === undefined && req.tabId >= 0) {
        void browser.tabs.get(req.tabId).then((tab: { url?: string }) => {
          if (typeof tab.url !== "string") return;
          for (const buffer of requestBuffers) {
            if (buffer.get(req.requestId) === req) req.documentUrl = tab.url;
          }
        }).catch(() => {});
      }
    },
    urlFilters,
    BeforeSendRequestParams,
  );

  browser.webRequest.onBeforeSendHeaders.addListener(
    async (details: BeforeSendHeaderRequest) => {
      for (let i = 0; i < requestBuffers.length; i++) {
        const req = requestBuffers[i].get(details.requestId);
        if (
          req === undefined ||
          req.tabId !== details.tabId ||
          (details.url !== undefined && req.url !== details.url)
        ) {
          continue;
        }

        if (!(await ensureDocumentUrl(req))) {
          requestBuffers[i].delete(details.requestId);
          continue;
        }
        requestBuffers[i].delete(details.requestId);
        if (details.requestHeaders !== undefined) {
          details.requestHeaders.forEach(
            ({ name, value }) => (req.headers[name] = value),
          );
        } else if (details.headers !== undefined) {
          Object.entries(details.headers).forEach(
            ([name, value]) => (req.headers[name] = value),
          );
        }

        await filters[i].onMatched(req);
      }
    },
    urlFilters,
    BeforeSendHeadersParams,
  );
  const clearRequest = (details: { requestId: string }): void => {
    for (const buffer of requestBuffers) buffer.delete(details.requestId);
  };
  browser.webRequest.onCompleted.addListener(clearRequest, urlFilters);
  browser.webRequest.onErrorOccurred.addListener(clearRequest, urlFilters);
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
      if (typeof details.tabId !== "number") return;

      const body = decodeRawBody(details.requestBody?.raw);
      const event = createTrackingEvent({
        requestId: details.requestId,
        url: details.url,
        method: details.method,
        timestamp: details.timeStamp ?? Date.now(),
        body,
        tabId: details.tabId,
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
