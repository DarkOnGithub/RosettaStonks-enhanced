import {
  AutomationBackgroundMessageType,
  AutomationLeaseStorageKey,
  AutomationStatusStorageKey,
} from "../lib/activity_automation.ts";

export const AutomationBackgroundStoragePrefix = "rosettastonks.automation.background.tab.";

interface AutomationBackgroundMessage {
  type: typeof AutomationBackgroundMessageType;
  active: boolean;
  documentUrl: string;
}

export interface AutomationMessageSender {
  frameId?: number;
  url?: string;
  tab?: { id?: number };
}
export interface AutomationBackgroundResponse {
  success: boolean;
  error?: string;
}

export interface AutomationBackgroundTab {
  id?: number;
  url?: string;
  autoDiscardable?: boolean;
  readonly frozen?: boolean;
}

export interface AutomationBackgroundBrowser {
  runtime: {
    onMessage: {
      addListener(
        listener: (
          message: unknown,
          sender: AutomationMessageSender,
          sendResponse: (response: AutomationBackgroundResponse) => void,
        ) => boolean | void,
      ): void;
    };
  };
  tabs: {
    get(tabId: number): Promise<AutomationBackgroundTab>;
    query(queryInfo: Record<string, never>): Promise<AutomationBackgroundTab[]>;
    update(tabId: number, properties: { autoDiscardable?: boolean }): Promise<unknown>;
    onUpdated: {
      addListener(
        listener: (tabId: number, changeInfo: AutomationBackgroundChangeInfo, tab: AutomationBackgroundTab) => void,
      ): void;
    };
    onRemoved: {
      addListener(listener: (tabId: number) => void): void;
    };
  };
  storage: {
    local: {
      get(keys: null | string): Promise<Record<string, unknown>>;
      set(items: Record<string, unknown>): Promise<void>;
      remove(keys: string): Promise<void>;
    };
  };
  scripting: {
    executeScript(options: {
      target: { tabId: number; frameIds: number[] };
      world: "MAIN";
      args: [string, string, string];
      func: (documentUrl: string, leaseKey: string, statusKey: string) => boolean;
    }): Promise<Array<{ result?: unknown }>>;
  };
}

export interface AutomationBackgroundChangeInfo {
  status?: string;
  url?: string;
  frozen?: boolean;
}

interface StoredProtection {
  documentUrl: string;
  autoDiscardable: boolean;
}

export interface AutomationBackgroundController {
  onMessage(message: unknown, sender: AutomationMessageSender): Promise<void> | null;
  onUpdated(tabId: number, changeInfo: AutomationBackgroundChangeInfo, tab: AutomationBackgroundTab): Promise<void>;
  onRemoved(tabId: number): Promise<void>;
  reconcile(): Promise<void>;
}

function storageKey(tabId: number): string {
  return `${AutomationBackgroundStoragePrefix}${tabId}`;
}

function isNativeActivityUrl(value: string): boolean {
  try {
    const url = new URL(value);
    return url.origin === "https://totale.rosettastone.com" && /^\/(?:.*\/)?PATH_\d+\/?$/u.test(url.pathname);
  } catch {
    return false;
  }
}

function isBackgroundMessage(value: unknown): value is AutomationBackgroundMessage {
  if (typeof value !== "object" || value === null) return false;
  const message = value as Partial<AutomationBackgroundMessage>;
  return message.type === AutomationBackgroundMessageType && typeof message.active === "boolean" &&
    typeof message.documentUrl === "string" && isNativeActivityUrl(message.documentUrl);
}

function isStoredProtection(value: unknown): value is StoredProtection {
  if (typeof value !== "object" || value === null || Array.isArray(value)) return false;
  const record = value as Partial<StoredProtection>;
  return typeof record.documentUrl === "string" && isNativeActivityUrl(record.documentUrl) &&
    typeof record.autoDiscardable === "boolean";
}

function mainPageHasActiveRun(
  documentUrl: string,
  leaseKey: string,
  statusKey: string,
): boolean {
  if (globalThis.location.href !== documentUrl) return false;
  if (globalThis.sessionStorage.getItem(leaseKey) !== "true") return false;
  const storedStatus = globalThis.sessionStorage.getItem(statusKey);
  if (storedStatus === null) return false;
  let status: unknown;
  try {
    status = JSON.parse(storedStatus);
  } catch {
    return false;
  }
  if (typeof status !== "object" || status === null) return false;
  const current = status as { documentUrl?: unknown; state?: unknown };
  return current.documentUrl === documentUrl && (current.state === "running" || current.state === "saving");
}

export function createAutomationBackgroundController(
  api: AutomationBackgroundBrowser,
): AutomationBackgroundController {
  const operations = new Map<number, Promise<void>>();

  function serialize(tabId: number, operation: () => Promise<void>): Promise<void> {
    const queued = (operations.get(tabId) ?? Promise.resolve()).catch(() => undefined).then(operation);
    const settled = queued.finally(() => {
      if (operations.get(tabId) === settled) operations.delete(tabId);
    });
    operations.set(tabId, settled);
    return settled;
  }

  async function readProtection(tabId: number): Promise<StoredProtection | undefined> {
    const key = storageKey(tabId);
    const values = await api.storage.local.get(key);
    const value = values[key];
    return isStoredProtection(value) ? value : undefined;
  }

  async function removeProtection(tabId: number): Promise<void> {
    await api.storage.local.remove(storageKey(tabId));
  }

  async function protect(tabId: number, documentUrl: string): Promise<void> {
    const tab = await api.tabs.get(tabId);
    if (tab.url !== documentUrl) return;
    if (typeof tab.autoDiscardable !== "boolean") {
      throw new Error(`Could not read the auto-discardable state for tab ${tabId}.`);
    }
    const previous = await readProtection(tabId);
    const protection = {
      documentUrl,
      autoDiscardable: previous?.autoDiscardable ?? tab.autoDiscardable,
    };
    if (previous?.documentUrl !== documentUrl) {
      await api.storage.local.set({ [storageKey(tabId)]: protection });
    }
    if (tab.autoDiscardable !== false) {
      await api.tabs.update(tabId, { autoDiscardable: false });
    }
  }

  async function restore(
    tabId: number,
    protection: StoredProtection,
    currentTab?: AutomationBackgroundTab,
  ): Promise<void> {
    const tab = currentTab ?? await api.tabs.get(tabId);
    if (tab.autoDiscardable !== protection.autoDiscardable) {
      await api.tabs.update(tabId, { autoDiscardable: protection.autoDiscardable });
    }
    await removeProtection(tabId);
  }

  async function reconcileTab(tabId: number): Promise<void> {
    const protection = await readProtection(tabId);
    if (protection === undefined) {
      const values = await api.storage.local.get(storageKey(tabId));
      if (Object.hasOwn(values, storageKey(tabId))) await removeProtection(tabId);
      return;
    }

    let tab: AutomationBackgroundTab;
    try {
      tab = await api.tabs.get(tabId);
    } catch (error) {
      const openTabs = await api.tabs.query({});
      if (openTabs.some((candidate) => candidate.id === tabId)) throw error;
      await removeProtection(tabId);
      return;
    }

    if (tab.frozen === true) {
      if (tab.url !== protection.documentUrl) {
        await restore(tabId, protection, tab);
        return;
      }
      if (tab.autoDiscardable !== false) {
        await api.tabs.update(tabId, { autoDiscardable: false });
      }
      return;
    }

    if (typeof tab.url === "string" && isNativeActivityUrl(tab.url)) {
      const result = await api.scripting.executeScript({
        target: { tabId, frameIds: [0] },
        world: "MAIN",
        args: [tab.url, AutomationLeaseStorageKey, AutomationStatusStorageKey],
        func: mainPageHasActiveRun,
      });
      const active = result[0]?.result;
      if (typeof active !== "boolean") {
        throw new Error(`Could not read the current automation lease for tab ${tabId}.`);
      }
      if (active) {
        if (protection.documentUrl !== tab.url) {
          await api.storage.local.set({
            [storageKey(tabId)]: { documentUrl: tab.url, autoDiscardable: protection.autoDiscardable },
          });
        }
        if (tab.autoDiscardable !== false) {
          await api.tabs.update(tabId, { autoDiscardable: false });
        }
        return;
      }
    }

    await restore(tabId, protection, tab);
  }

  return {
    onMessage(message: unknown, sender: AutomationMessageSender): Promise<void> | null {
      if (!isBackgroundMessage(message) || sender.frameId !== 0 ||
        typeof sender.tab?.id !== "number" || !Number.isSafeInteger(sender.tab.id) ||
        sender.url !== message.documentUrl) {
        return null;
      }
      const tabId = sender.tab.id;
      const documentUrl = message.documentUrl;
      return serialize(tabId, async () => {
        if (message.active) {
          await protect(tabId, documentUrl);
          return;
        }

        const protection = await readProtection(tabId);
        if (protection === undefined || protection.documentUrl !== documentUrl) return;
        const tab = await api.tabs.get(tabId);
        if (tab.url !== documentUrl) return;
        await restore(tabId, protection, tab);
      });
    },

    onUpdated(
      tabId: number,
      changeInfo: AutomationBackgroundChangeInfo,
      _tab: AutomationBackgroundTab,
    ): Promise<void> {
      const navigating = changeInfo.status === "loading" ||
        (typeof changeInfo.url === "string" && changeInfo.url.length > 0);
      if (!navigating && changeInfo.frozen !== false) return Promise.resolve();
      return serialize(tabId, async () => {
        if (!navigating && changeInfo.frozen === false) {
          await reconcileTab(tabId);
          return;
        }
        const protection = await readProtection(tabId);
        if (protection === undefined) return;
        const tab = await api.tabs.get(tabId);
        if (changeInfo.status === "loading" ||
          (typeof changeInfo.url === "string" && changeInfo.url !== protection.documentUrl)) {
          await restore(tabId, protection, tab);
        }
      });
    },

    onRemoved(tabId: number): Promise<void> {
      return serialize(tabId, () => removeProtection(tabId));
    },

    async reconcile(): Promise<void> {
      const values = await api.storage.local.get(null);
      const storedKeys = Object.keys(values).filter((key) => key.startsWith(AutomationBackgroundStoragePrefix));
      const reconciliations: Promise<void>[] = [];
      for (const key of storedKeys) {
        const suffix = key.slice(AutomationBackgroundStoragePrefix.length);
        const tabId = Number(suffix);
        if (!/^\d+$/u.test(suffix) || !Number.isSafeInteger(tabId) || String(tabId) !== suffix) {
          await api.storage.local.remove(key);
          continue;
        }
        reconciliations.push(serialize(tabId, () => reconcileTab(tabId)));
      }
      await Promise.all(reconciliations);
    },
  };
}

function logBackgroundError(error: unknown): void {
  console.error("Automation background lifecycle operation failed:", error);
}

export function setupAutomationBackgroundListener(
  api: AutomationBackgroundBrowser = browser as unknown as AutomationBackgroundBrowser,
): AutomationBackgroundController {
  const controller = createAutomationBackgroundController(api);
  api.runtime.onMessage.addListener((message, sender, sendResponse) => {
    const operation = controller.onMessage(message, sender);
    if (operation === null) return undefined;
    void operation.then(
      () => sendResponse({ success: true }),
      (error: unknown) => {
        logBackgroundError(error);
        sendResponse({ success: false, error: error instanceof Error ? error.message : String(error) });
      },
    ).catch(logBackgroundError);
    return true;
  });
  api.tabs.onUpdated.addListener((tabId, changeInfo, tab) => {
    void controller.onUpdated(tabId, changeInfo, tab).catch(logBackgroundError);
  });
  api.tabs.onRemoved.addListener((tabId) => {
    void controller.onRemoved(tabId).catch(logBackgroundError);
  });
  void controller.reconcile().catch(logBackgroundError);
  return controller;
}
