import {
  AutomationHookKey,
  isAutomationActive,
  type AutomationAPI,
  type AutomationCommand,
  type AutomationStatus,
} from "../lib/activity_automation.ts";
import { AutomationQueueErrorStorageKey, AutomationQueueStorageKey } from "../lib/automation_queue.ts";
import {
  AutomationSessionStorageKey,
  queuedWaitMs,
  readAutomationSession,
  type AutomationSession,
  type QueuedWait,
} from "../lib/automation_progress.ts";

interface PageQueueItem {
  title: string;
  targetTotalTimeMs: number;
  expectedWaitMs?: number;
}

interface BoundTab {
  id: number;
  url: string;
}

interface PageDispatchResult {
  hookPresent: boolean;
  urlMatches: boolean;
  status: AutomationStatus | null;
  queue: PageQueueItem[];
  queueError: string | null;
  session: string | null;
}

export interface AutomationQueueInfo {
  queue: QueuedWait[];
  queueError: string | null;
  session: AutomationSession | null;
}

const HookBundle = "dist/path_score_hook.js";

async function getActiveTab(): Promise<BoundTab> {
  const [tab] = await browser.tabs.query({ active: true, currentWindow: true });
  if (typeof tab?.id !== "number" || typeof tab.url !== "string") {
    throw new Error("Open a Rosetta Stone Foundations activity tab first.");
  }
  if (new URL(tab.url).hostname !== "totale.rosettastone.com") {
    throw new Error("Open a Rosetta Stone Foundations activity tab first.");
  }
  return { id: tab.id, url: tab.url };
}

function sameTab(left: BoundTab, right: BoundTab): boolean {
  return left.id === right.id && left.url === right.url;
}


async function dispatchOnPage(tabId: number, command: AutomationCommand): Promise<PageDispatchResult> {
  const execution = await browser.scripting.executeScript({
    target: { tabId },
    world: "MAIN",
    args: [AutomationHookKey, command, AutomationQueueStorageKey, AutomationQueueErrorStorageKey, AutomationSessionStorageKey],
    func: async (
      hookKey: string,
      pageCommand: AutomationCommand,
      queueKey: string,
      queueErrorKey: string,
      sessionKey: string,
    ): Promise<PageDispatchResult> => {
      let queue: PageQueueItem[] = [];
      let queueError: string | null = null;
      let session: string | null = null;
      try {
        const rawQueue = globalThis.sessionStorage.getItem(queueKey);
        const parsedQueue: unknown = rawQueue === null ? [] : JSON.parse(rawQueue);
        if (Array.isArray(parsedQueue)) {
          const items: unknown[] = parsedQueue;
          queue = items.flatMap((item) => {
            if (typeof item !== "object" || item === null) return [];
            const { title, targetTotalTimeMs, expectedWaitMs } = item as Partial<PageQueueItem>;
            if (typeof title !== "string" || typeof targetTotalTimeMs !== "number") return [];
            return [{ title, targetTotalTimeMs, expectedWaitMs }];
          });
        }
        queueError = globalThis.sessionStorage.getItem(queueErrorKey);
        session = globalThis.sessionStorage.getItem(sessionKey);
      } catch {
        queue = [];
      }
      const queueInfo = { queue, queueError, session };
      if (pageCommand.expectedUrl === undefined || globalThis.location.href !== pageCommand.expectedUrl) {
        return { hookPresent: true, urlMatches: false, status: null, ...queueInfo };
      }
      const host = globalThis as typeof globalThis & Record<string, unknown>;
      const hook = host[hookKey] as AutomationAPI | undefined;
      if (hook === undefined || typeof hook.command !== "function" || typeof hook.activity !== "function") {
        return { hookPresent: false, urlMatches: true, status: null, ...queueInfo };
      }
      return {
        hookPresent: true,
        urlMatches: true,
        status: await hook.command(pageCommand),
        ...queueInfo,
      };
    },
  });
  const result = execution[0]?.result as PageDispatchResult | undefined;
  if (result === undefined) throw new Error("The automation page did not return a status.");
  return result;
}

export class AutomationService {
  private boundTab: BoundTab | null = null;
  private readonly injectionAttempts = new Set<string>();
  private latestQueueInfo: AutomationQueueInfo = { queue: [], queueError: null, session: null };

  queueInfo(): AutomationQueueInfo {
    return { ...this.latestQueueInfo, queue: [...this.latestQueueInfo.queue] };
  }
  private async resolveTab(action: AutomationCommand["action"]): Promise<BoundTab> {
    const boundTab = this.boundTab;
    if (boundTab === null) return getActiveTab();
    const tab = await browser.tabs.get(boundTab.id);
    if (typeof tab.url !== "string" || (tab.url !== boundTab.url && action !== "status")) {
      throw new Error("The activity page URL changed. Reopen the popup on the intended activity.");
    }
    return { id: boundTab.id, url: tab.url };
  }

  async command(command: AutomationCommand): Promise<AutomationStatus | null> {
    if (command.action === "start") throw new Error("Prepare an activity card to start auto-completion with its cumulative target.");
    const tab = await this.resolveTab(command.action);
    if (command.expectedUrl !== undefined && command.expectedUrl !== tab.url) {
      throw new Error("The bound activity URL changed. Reopen the popup on the intended activity.");
    }

    if (command.action !== "status") {
      if (this.boundTab === null) {
        throw new Error("Read the activity status before controlling automation.");
      }
      if (this.boundTab !== null && !sameTab(this.boundTab, tab)) {
        throw new Error("The bound activity changed. Return to the activity tab bound to this run.");
      }
    }


    const pageCommand: AutomationCommand = { ...command, expectedUrl: tab.url };
    const result = await this.dispatch(tab.id, pageCommand);
    this.latestQueueInfo = {
      queue: result.queue.map((item) => ({ title: item.title, waitMs: queuedWaitMs(item) })),
      queueError: result.queueError,
      session: readAutomationSession(result.session),
    };
    if (result.status === null) {
      if (command.action === "status") {
        this.boundTab = tab;
        return null;
      }
      throw new Error("The activity automation could not perform that action on this page.");
    }
    if (result.status.documentUrl !== tab.url) {
      if (command.action === "status" && !isAutomationActive(result.status)) {
        this.boundTab = tab;
        return null;
      }
      throw new Error("The activity URL changed while automation was running.");
    }

    this.boundTab = tab;
    return result.status;
  }

  private async dispatch(tabId: number, command: AutomationCommand): Promise<PageDispatchResult> {
    let result = await dispatchOnPage(tabId, command);
    if (!result.urlMatches) {
      throw new Error("The activity page URL changed. Reopen the popup on the intended activity.");
    }
    if (result.hookPresent) return result;

    const attemptKey = `${tabId}:${command.expectedUrl}`;
    if (this.injectionAttempts.has(attemptKey)) {
      throw new Error("The activity automation hook is unavailable. Refresh the Rosetta page and try again.");
    }
    this.injectionAttempts.add(attemptKey);
    await browser.scripting.executeScript({
      target: { tabId },
      world: "MAIN",
      files: [HookBundle],
    });
    result = await dispatchOnPage(tabId, command);
    if (!result.urlMatches) {
      throw new Error("The activity page URL changed. Reopen the popup on the intended activity.");
    }
    if (!result.hookPresent) {
      throw new Error("The activity automation hook is unavailable. Refresh the Rosetta page and try again.");
    }
    return result;
  }
}
