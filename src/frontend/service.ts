import {
  DOMParser as XmlParser,
  XMLSerializer as XmlSerializer,
  ParseError,
  onWarningStopParsing,
  type Element,
} from "npm:@xmldom/xmldom@0.9.12";
import {
  FluencyBuilderTimeRequestKey,
  foundationsCourseRequestKey,
  foundationsTimeRequestKey,
} from "../lib/env.ts";
import { PathScoreMaxDeltaTimeMs, pathScoreTimingLockName } from "../lib/path_score_time.ts";
import {
  PathScoreDrainKey,
  PathScorePayloadEnabledStorageKey,
  PathScorePendingTargetStorageKey,
  PathScoreToggleEvent,
} from "../lib/path_score.ts";
import type { PathScoreActivityIdentity } from "../lib/path_score_verification.ts";
import {
  AutomationLeaseStorageKey,
  ValidationLeaseStorageKey,
} from "../lib/activity_automation.ts";
import { copyRequest, Request } from "../lib/request.ts";
import {
  ValidationJobMessageType,
  type ValidationJobMessage,
} from "../lib/validation_job.ts";
import { getProduct, getTab, Product } from "../lib/product.ts";

interface ActivityWriteReservation {
  nonce: string;
  lease: string;
}

const xmlParser = new XmlParser({ onError: onWarningStopParsing });
const xmlSerializer = new XmlSerializer();

export enum Feature {
  AddTime,
  ValidateLesson,
}

export interface Service {
  isFeatureReady(feature: Feature): Promise<boolean>;
  addTime(time: Date): Promise<void>;
  validateLesson(): Promise<void>;
}

async function getRequest(key: string): Promise<Request | undefined> {
  const req: Request | undefined = (await browser.storage.session.get(key))[
    key
  ];
  return req;
}
function requestBelongsToTab(req: Request, tab: Tab): boolean {
  if (
    req.tabId !== tab.id ||
    req.documentUrl === undefined ||
    tab.url === undefined
  ) {
    return false;
  }
  try {
    const capturedUrl = new URL(req.documentUrl);
    const activeUrl = new URL(tab.url);
    return (
      capturedUrl.origin === activeUrl.origin &&
      capturedUrl.pathname === activeUrl.pathname
    );
  } catch {
    return false;
  }
}

function requestAllowsHome(req: Request, tab: Tab): boolean {
  if (req.tabId !== tab.id || req.documentUrl === undefined || tab.url === undefined) {
    return false;
  }
  try {
    const capturedUrl = new URL(req.documentUrl);
    const activeUrl = new URL(tab.url);
    return capturedUrl.origin === activeUrl.origin &&
      (capturedUrl.pathname === activeUrl.pathname || activeUrl.pathname === "/");
  } catch {
    return false;
  }
}

async function assertRequestDocument(req: Request, allowHome = false): Promise<void> {
  const tab = await browser.tabs.get(req.tabId);
  const belongs = allowHome
    ? requestAllowsHome(req, tab)
    : requestBelongsToTab(req, tab);
  if (!belongs) {
    throw Error("The activity changed. Start the intended activity again before validating.");
  }
}
async function getFoundationsCourseRequest(): Promise<Request | undefined> {
  try {
    const tab = await getTab();
    if (typeof tab.id !== "number") return undefined;
    const req = await getRequest(foundationsCourseRequestKey(tab.id));
    return req !== undefined && requestBelongsToTab(req, tab) ? req : undefined;
  } catch {
    return undefined;
  }
}
async function getFoundationsTimeRequest(): Promise<Request | undefined> {
  try {
    const tab = await getTab();
    if (typeof tab.id !== "number") return undefined;
    const req = await getRequest(foundationsTimeRequestKey(tab.id));
    return req !== undefined && requestBelongsToTab(req, tab) ? req : undefined;
  } catch {
    return undefined;
  }
}

async function sendRequest(req: Request): Promise<void> {
  const tab = await getTab();

  const reqStr = JSON.stringify(req);
  await browser.scripting.executeScript({
    target: {
      tabId: tab.id,
    },
    args: [reqStr],
    func: async (reqStr: string) => {
      const req = JSON.parse(reqStr);
      await fetch(req.url, {
        method: req.method,
        headers: req.headers,
        body: req.body,
      });
    },
  });
}

export async function getService(): Promise<Service> {
  const product = await getProduct();

  console.debug(`Detected "${product}" product`);

  switch (product) {
    case Product.Foundations:
      return new FoundationsService();
    case Product.FluencyBuilder:
      return new FluencyBuilderService();
  }
}

export class FluencyBuilderService implements Service {
  async isFeatureReady(feature: Feature): Promise<boolean> {
    if (feature === Feature.ValidateLesson) {
      return false;
    } else if (feature === Feature.AddTime) {
      const request = await getRequest(FluencyBuilderTimeRequestKey);
      if (request?.body == undefined) return false;

      // Check message is unskipped
      return JSON.parse(request.body).variables.messages.every(
        ({ skip }: { skip: boolean }) => !skip,
      );
    }
    return false;
  }

  async addTime(time: Date): Promise<void> {
    const req = await getRequest(FluencyBuilderTimeRequestKey);
    if (req === undefined || req.body === null)
      throw Error("Could not add time");

    const body = JSON.parse(req.body);
    for (let i = 0; i < body.variables.messages.length; i++) {
      const msg = body.variables.messages[i];
      msg.durationMs = Math.round(
        time.getTime() / body.variables.messages.length,
      );
      msg.activityAttemptId = crypto.randomUUID();
      msg.activityStepAttemptId = crypto.randomUUID();
    }
    req.body = JSON.stringify(body);

    console.debug("sending request", req);

    // needs to use this method, as the backend checks for the Origin
    // header which cannot manually be set.
    await sendRequest(req);

    console.debug("successfully sent request");
  }

  validateLesson(): Promise<void> {
    throw new Error("TODO: not implemented");
  }
}

export class FoundationsService implements Service {
  /**
   * The maximum time a request can have
   */
  private maxTime = PathScoreMaxDeltaTimeMs;

  private createTimeRequest(base: Request, timeMs: number): Request {
    const res = copyRequest(base);
    const root = this.parseXml(res.body ?? "", "lesson path score");
    this.setXmlText(root, "delta_time", timeMs.toString());
    this.setXmlText(root, "updated_at", Date.now().toString());
    res.body = xmlSerializer.serializeToString(root);
    return res;
  }

  private getTimeRequests(base: Request, time: Date): Request[] {
    let remaining = time.getTime();
    const result: Request[] = [];
    while (remaining > this.maxTime) {
      result.push(this.createTimeRequest(base, this.maxTime));
      remaining -= this.maxTime;
    }

    if (remaining > 0) result.push(this.createTimeRequest(base, remaining));

    return result;
  }

  async addTime(time: Date): Promise<void> {
    const req = await getFoundationsTimeRequest();
    if (req === undefined) throw Error("Could not add time");

    const requests = this.getTimeRequests(req, time);
    if (requests.length === 0) return;
    const reservation = await this.reserveActivityWrites(req, false);
    try {
      console.debug("sending requests", requests);
      await Promise.all(
        requests.map((request) =>
          this.checkedFetch(
            request.url,
            {
              method: request.method,
              headers: request.headers,
              body: request.body,
            },
            "Saving lesson path score",
          )
        ),
      );
    } finally {
      await this.releaseActivityWrites(req, reservation);
    }
  }

  private tryParseXml(xml: string): Element | null {
    try {
      return xmlParser.parseFromString(xml, "text/xml").documentElement;
    } catch (error) {
      if (error instanceof ParseError) return null;
      throw error;
    }
  }

  private parseXml(xml: string, description: string): Element {
    const root = this.tryParseXml(xml);
    if (root === null) throw Error(`Could not parse ${description} XML`);
    return root;
  }

  private async checkedFetch(
    url: string,
    init: RequestInit,
    description: string,
  ): Promise<Response> {
    const response = await fetch(url, init);
    if (!response.ok) {
      throw Error(
        `${description} failed with HTTP ${response.status}`,
      );
    }

    const text = await response.clone().text();
    if (text.trim() === "") return response;

    const root = this.tryParseXml(text);
    if (root === null) return response;

    const errorElements = [
      root,
      ...Array.from(root.getElementsByTagName("error")),
      ...Array.from(root.getElementsByTagName("errors")),
      ...Array.from(root.getElementsByTagName("failure")),
    ].filter((element) => /^(?:error|errors|failure)$/iu.test(element.tagName));
    if (errorElements.length === 0) return response;

    const reason = errorElements
      .map((element) => element.textContent?.trim().replace(/\s+/gu, " ") ?? "")
      .find((value) => value !== "");
    throw Error(
      reason === undefined
        ? `${description} failed with an XML error response`
        : `${description} failed with an XML error response: ${reason}`,
    );
  }

  private getXmlText(element: Element, field: string): string | null {
    const fieldElement = element.getElementsByTagName(field).item(0);
    const value = fieldElement?.textContent?.trim() ?? "";
    return value === "" ? null : value;
  }

  private requireXmlText(
    element: Element,
    field: string,
    description: string,
  ): string {
    const value = this.getXmlText(element, field);
    if (value === null) {
      throw Error(`${description} is missing ${field}`);
    }
    return value;
  }

  private setXmlText(element: Element, field: string, value: string): void {
    let fieldElement = element.getElementsByTagName(field).item(0);
    if (fieldElement === null) {
      fieldElement = element.ownerDocument.createElement(field);
      element.appendChild(fieldElement);
    }
    fieldElement.textContent = value;
  }

  private removeXmlFields(element: Element, fields: string[]): void {
    for (const field of fields) {
      const matches = element.getElementsByTagName(field);
      let child: Element | null;
      while ((child = matches.item(0)) !== null) child.parentNode!.removeChild(child);
    }
  }

  private getPathScoresUrl(req: Request): URL {
    const url = new URL(req.url);
    if (
      url.hostname !== "tracking.rosettastone.com" ||
      !/\/path_step_scores\/?$/i.test(url.pathname)
    ) {
      throw Error(
        `Cannot validate lesson: captured URL is not a path_step_scores endpoint (${req.url})`,
      );
    }
    url.pathname = url.pathname.replace(
      /\/path_step_scores\/?$/i,
      "/path_scores",
    );
    url.searchParams.delete("method");
    url.searchParams.delete("_method");
    url.searchParams.set("_method", "get");
    return url;
  }

  private getScoreIdentity(url: URL): PathScoreActivityIdentity {
    const identity: PathScoreActivityIdentity = {
      course: "", unit_index: "", lesson_index: "", path_type: "", occurrence: "",
    };
    for (const field of Object.keys(identity) as Array<keyof PathScoreActivityIdentity>) {
      const value = url.searchParams.get(field);
      if (value === null || value === "") {
        throw Error(`Cannot validate lesson: captured request is missing ${field}`);
      }
      identity[field] = value;
    }
    return identity;
  }

  private async reserveActivityWrites(
    req: Request,
    allowHome: boolean,
  ): Promise<ActivityWriteReservation> {
    if (req.documentUrl === undefined) {
      throw Error("Cannot safely reserve activity writes without a bound document");
    }
    const documentUrl = req.documentUrl;
    const identity = this.getScoreIdentity(new URL(req.url));
    const nonce = crypto.randomUUID();
    const lease = JSON.stringify({ nonce, documentUrl, identity });
    await assertRequestDocument(req, allowHome);
    const execution = await browser.scripting.executeScript({
      target: { tabId: req.tabId },
      world: "MAIN",
      args: [
        documentUrl,
        allowHome,
        lease,
        AutomationLeaseStorageKey,
        ValidationLeaseStorageKey,
        nonce,
      ],
      func: (
        expectedDocument: string,
        acceptsHome: boolean,
        leaseValue: string,
        automationKey: string,
        validationKey: string,
        cleanupNonce: string,
      ): "acquired" | "stale" | "automation" | "manual" => {
        const expected = new URL(expectedDocument);
        const isActivity = (): boolean =>
          globalThis.location.origin === expected.origin &&
          globalThis.location.pathname === expected.pathname;
        const isHome = (): boolean =>
          acceptsHome &&
          globalThis.location.origin === expected.origin &&
          globalThis.location.pathname === "/";
        if (!isActivity() && !isHome()) return "stale";
        if (globalThis.sessionStorage.getItem(automationKey) !== null) {
          return "automation";
        }
        if (globalThis.sessionStorage.getItem(validationKey) !== null) {
          return "manual";
        }

        globalThis.sessionStorage.setItem(validationKey, leaseValue);
        const cleanupKey = `__rosettastonks_validation_cleanup_${cleanupNonce}`;
        const page = globalThis as unknown as Record<string, unknown>;
        function cleanup(): void {
          if (globalThis.sessionStorage.getItem(validationKey) === leaseValue) {
            globalThis.sessionStorage.removeItem(validationKey);
          }
          if (page[cleanupKey] === cleanup) delete page[cleanupKey];
        }
        page[cleanupKey] = cleanup;
        if (typeof globalThis.addEventListener === "function") {
          globalThis.addEventListener("pagehide", cleanup, { once: true });
        }
        return "acquired";
      },
    });
    const result = execution[0]?.result;
    if (result === "automation") {
      throw Error("Activity automation is active. Stop it before saving activity scores.");
    }
    if (result === "manual") {
      throw Error("Another manual activity write is already active.");
    }
    if (result !== "acquired") {
      throw Error("The activity changed before activity writes could start.");
    }
    return { nonce, lease };
  }

  private async releaseActivityWrites(
    req: Request,
    reservation: ActivityWriteReservation,
  ): Promise<void> {
    await browser.scripting.executeScript({
      target: { tabId: req.tabId },
      world: "MAIN",
      args: [
        reservation.nonce,
        reservation.lease,
        ValidationLeaseStorageKey,
      ],
      func: (
        nonce: string,
        leaseValue: string,
        validationKey: string,
      ): void => {
        const raw = globalThis.sessionStorage.getItem(validationKey);
        if (raw === leaseValue) globalThis.sessionStorage.removeItem(validationKey);
        const cleanupKey = `__rosettastonks_validation_cleanup_${nonce}`;
        const page = globalThis as unknown as Record<string, unknown>;
        const cleanup = page[cleanupKey];
        if (typeof cleanup === "function") {
          if (typeof globalThis.removeEventListener === "function") {
            globalThis.removeEventListener("pagehide", cleanup as EventListener);
          }
          delete page[cleanupKey];
        }
      },
    });
  }

  private async finishPendingTiming(req: Request): Promise<void> {
    const pathScoresUrl = this.getPathScoresUrl(req);
    const identity = this.getScoreIdentity(pathScoresUrl);
    await assertRequestDocument(req, true);
    const execution = await browser.scripting.executeScript({
      target: { tabId: req.tabId },
      world: "MAIN",
      args: [
        pathScoreTimingLockName(pathScoresUrl.toString(), identity),
        req.documentUrl,
        identity,
        PathScoreDrainKey,
        PathScorePayloadEnabledStorageKey,
        PathScorePendingTargetStorageKey,
        PathScoreToggleEvent,
      ],
      func: async (
        lockName: string,
        expectedDocument: string,
        expectedIdentity: PathScoreActivityIdentity,
        drainKey: string,
        enabledKey: string,
        targetKey: string,
        toggleEvent: string,
      ): Promise<boolean> => {
        const expected = new URL(expectedDocument);
        const isActivity = (): boolean =>
          globalThis.location.origin === expected.origin &&
          globalThis.location.pathname === expected.pathname;
        const isHome = (): boolean =>
          globalThis.location.origin === expected.origin &&
          globalThis.location.pathname === "/";
        if ((!isActivity() && !isHome()) || globalThis.navigator.locks === undefined) {
          return false;
        }

        const hasOtherPreparation = (): boolean => {
          const raw = globalThis.sessionStorage.getItem(targetKey);
          if (raw === null) return false;
          const target = JSON.parse(raw) as { identity?: PathScoreActivityIdentity };
          return target.identity === undefined ||
            Object.keys(expectedIdentity).some((field) =>
              target.identity?.[field as keyof PathScoreActivityIdentity] !==
                expectedIdentity[field as keyof PathScoreActivityIdentity]
            );
        };

        const drain = (globalThis as unknown as Record<string, unknown>)[drainKey];
        if (typeof drain === "function") {
          await (drain as (value: PathScoreActivityIdentity) => Promise<void>)(
            expectedIdentity,
          );
        }
        if (!isActivity() && !isHome()) return false;
        return await globalThis.navigator.locks.request(lockName, () => {
          if (!isActivity() && !isHome()) return false;
          if (isHome() && hasOtherPreparation()) return true;
          globalThis.sessionStorage.setItem(enabledKey, "false");
          globalThis.sessionStorage.removeItem(targetKey);
          globalThis.dispatchEvent(new Event(toggleEvent));
          return true;
        });
      },
    });
    if (execution[0]?.result !== true) {
      throw Error("Could not safely finish pending timing. Keep the intended Foundations activity open and refresh before validating.");
    }
  }

  private recordedTimeMs(score: Element): number {
    const value = Number(this.requireXmlText(score, "total_time", "path_score"));
    if (!Number.isSafeInteger(value) || value < 0) {
      throw Error("Cannot validate activity: recorded time is unreadable");
    }
    return value;
  }

  private async waitBetweenWrites(): Promise<void> {
    const { promise, resolve } = Promise.withResolvers<void>();
    setTimeout(resolve, 1_000);
    await promise;
  }

  private getChallengeCount(element: Element, description: string): number {
    const raw = this.requireXmlText(
      element,
      "number_of_challenges",
      description,
    );
    const count = Number(raw);
    if (!Number.isSafeInteger(count) || count <= 0) {
      throw Error(
        `${description} has an invalid number_of_challenges value (${raw})`,
      );
    }
    return count;
  }

  private async generateValidateRequests(req: Request): Promise<{
    requests: Request[];
    totalChallenges: number;
  }> {
    const res = await this.checkedFetch(
      req.url,
      {
        method: "GET",
        headers: req.headers,
        cache: "no-store",
      },
      "Reading lesson step scores",
    );
    const body = this.parseXml(
      await res.text(),
      "lesson step scores",
    );
    const steps = Array.from(body.getElementsByTagName("path_step_score"));
    if (steps.length === 0) {
      throw Error("Cannot validate lesson: no path_step_score records found");
    }

    const requests: Request[] = [];
    let totalChallenges = 0;
    const seenSteps = new Set<string>();
    const identity = this.getScoreIdentity(new URL(req.url));
    for (const step of steps) {
      const description = "path_step_score";
      const challengeCount = this.getChallengeCount(step, description);
      totalChallenges += challengeCount;
      const pathStep = this.requireXmlText(
        step,
        "path_step_media_id",
        description,
      );
      if (seenSteps.has(pathStep)) throw Error("Cannot validate activity: duplicate question score records");
      seenSteps.add(pathStep);
      for (const [field, expected] of Object.entries(identity)) {
        const actual = this.getXmlText(step, field);
        if (actual !== null && actual !== expected) {
          throw Error("Cannot validate activity: question scores belong to a different activity");
        }
      }
      const alreadyComplete =
        this.getXmlText(step, "complete")?.toLowerCase() === "true" &&
        this.getXmlText(step, "score_correct") === challengeCount.toString() &&
        this.getXmlText(step, "score_incorrect") === "0" &&
        this.getXmlText(step, "score_skipped") === "0";
      if (alreadyComplete) continue;

      this.setXmlText(step, "complete", "true");
      this.setXmlText(step, "score_correct", challengeCount.toString());
      this.setXmlText(step, "score_incorrect", "0");
      this.setXmlText(step, "score_skipped", "0");
      this.setXmlText(step, "updated_at", Date.now().toString());
      const url = new URL(req.url);
      url.searchParams.delete("method");
      url.searchParams.delete("_method");
      url.searchParams.set("_method", "put");
      url.searchParams.set("path_step_media_id", pathStep);
      requests.push({
        url: url.toString(),
        method: "POST",
        headers: req.headers,
        body: xmlSerializer.serializeToString(step),
        timestamp: new Date(),
        requestId: "-1",
        tabId: -1,
      });
    }

    return { requests, totalChallenges };
  }

  private async readCanonicalScore(req: Request): Promise<{
    pathScoresUrl: URL;
    score: Element;
  }> {
    const pathScoresUrl = this.getPathScoresUrl(req);
    const identity = this.getScoreIdentity(pathScoresUrl);
    const res = await this.checkedFetch(
      pathScoresUrl.toString(),
      {
        method: "GET",
        headers: req.headers,
        cache: "no-store",
      },
      "Reading lesson path scores",
    );
    const body = this.parseXml(await res.text(), "lesson path scores");
    const candidates = Array.from(body.getElementsByTagName("path_score"))
      .filter((score) =>
        Object.entries(identity).every(
          ([field, value]) => this.getXmlText(score, field) === value,
        )
      );
    if (candidates.length === 0) {
      throw Error(
        "Cannot validate lesson: no matching canonical path_score was found",
      );
    }
    if (candidates.length > 1) {
      throw Error(
        "Cannot validate lesson: multiple matching canonical path_scores were found",
      );
    }
    this.recordedTimeMs(candidates[0]);
    return { pathScoresUrl, score: candidates[0] };
  }

  private validateCanonicalChallengeCount(
    score: Element,
    totalChallenges: number,
  ): void {
    if (totalChallenges !== this.getChallengeCount(score, "path_score")) {
      throw Error(
        "Go through all questions in this activity before validating it.",
      );
    }
  }

  private canonicalScoreMatches(
    score: Element,
    totalChallenges: number,
  ): boolean {
    return (
      this.getXmlText(score, "complete")?.toLowerCase() === "true" &&
      this.getXmlText(score, "score_correct") === totalChallenges.toString() &&
      this.getXmlText(score, "score_incorrect") === "0" &&
      this.getXmlText(score, "score_skipped") === "0"
    );
  }

  private async updateAggregateScore(
    req: Request,
    totalChallenges: number,
    canonical: {
      pathScoresUrl: URL;
      score: Element;
    },
    followsStepWrite: boolean,
  ): Promise<void> {
    this.validateCanonicalChallengeCount(canonical.score, totalChallenges);
    if (this.canonicalScoreMatches(canonical.score, totalChallenges)) return;
    const beforeTimeMs = this.recordedTimeMs(canonical.score);
    if (followsStepWrite) await this.waitBetweenWrites();
    await assertRequestDocument(req, true);

    this.setXmlText(canonical.score, "complete", "true");
    this.setXmlText(
      canonical.score,
      "score_correct",
      totalChallenges.toString(),
    );
    this.setXmlText(canonical.score, "score_incorrect", "0");
    this.setXmlText(canonical.score, "score_skipped", "0");
    this.setXmlText(canonical.score, "delta_time", "0");
    this.setXmlText(canonical.score, "updated_at", Date.now().toString());
    this.removeXmlFields(canonical.score, ["total_time", "created_at"]);

    const aggregateUrl = new URL(canonical.pathScoresUrl);
    aggregateUrl.searchParams.delete("method");
    aggregateUrl.searchParams.delete("_method");
    aggregateUrl.searchParams.set("_method", "put");
    await this.checkedFetch(
      aggregateUrl.toString(),
      {
        method: "POST",
        headers: req.headers,
        body: xmlSerializer.serializeToString(canonical.score),
      },
      "Saving lesson path score",
    );

    const saved = await this.readCanonicalScore(req);
    this.validateCanonicalChallengeCount(saved.score, totalChallenges);
    if (!this.canonicalScoreMatches(saved.score, totalChallenges)) {
      throw Error("Saved lesson path score did not contain the requested completion");
    }
    if (this.recordedTimeMs(saved.score) !== beforeTimeMs) {
      throw Error("Activity time changed during validation. No timing retry was attempted.");
    }
  }

  async isFeatureReady(feature: Feature): Promise<boolean> {
    if (feature === Feature.ValidateLesson) {
      return (await getFoundationsCourseRequest()) !== undefined;
    } else if (feature === Feature.AddTime) {
      return (await getFoundationsTimeRequest()) !== undefined;
    }
    return false;
  }

  async validateLesson(): Promise<void> {
    const req = await getFoundationsCourseRequest();
    if (req === undefined || req.documentUrl === undefined) {
      throw Error(
        "No lesson tracking request was captured for the active tab. Start this lesson on Rosetta Stone, then validate it again.",
      );
    }
    await assertRequestDocument(req);
    const message: ValidationJobMessage = {
      type: ValidationJobMessageType,
      tabId: req.tabId,
      requestId: req.requestId,
      documentUrl: req.documentUrl,
    };
    const response = await browser.runtime.sendMessage(message) as
      { accepted?: boolean; error?: string } | undefined;
    if (response?.accepted !== true) {
      throw Error(response?.error ?? "Could not start lesson validation");
    }
  }

  async validateCapturedRequest(req: Request): Promise<void> {
    const reservation = await this.reserveActivityWrites(req, true);
    try {
      await this.finishPendingTiming(req);
      await assertRequestDocument(req, true);
      const { requests, totalChallenges } = await this.generateValidateRequests(req);
      let canonical = await this.readCanonicalScore(req);
      this.validateCanonicalChallengeCount(canonical.score, totalChallenges);

      for (let index = 0; index < requests.length; index++) {
        if (index > 0) await this.waitBetweenWrites();
        await assertRequestDocument(req, true);
        const { url, body, headers } = requests[index];
        await this.checkedFetch(
          url,
          { method: "POST", body, headers },
          "Saving lesson step score",
        );
      }
      if (requests.length > 0) {
        await assertRequestDocument(req, true);
        const savedSteps = await this.generateValidateRequests(req);
        if (savedSteps.requests.length > 0 || savedSteps.totalChallenges !== totalChallenges) {
          throw Error("Saved question scores did not contain the requested completion");
        }
        canonical = await this.readCanonicalScore(req);
        this.validateCanonicalChallengeCount(canonical.score, totalChallenges);
      }
      await this.updateAggregateScore(req, totalChallenges, canonical, requests.length > 0);
      await assertRequestDocument(req, true);
      await browser.tabs.reload(req.tabId);
    } finally {
      await this.releaseActivityWrites(req, reservation);
    }
  }
}

export async function validateCapturedRequest(req: Request): Promise<void> {
  await new FoundationsService().validateCapturedRequest(req);
}
