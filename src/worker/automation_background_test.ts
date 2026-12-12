import {
  AutomationBackgroundMessageType,
} from "../lib/activity_automation.ts";
import {
  AutomationBackgroundStoragePrefix,
  createAutomationBackgroundController,
  setupAutomationBackgroundListener,
  type AutomationBackgroundBrowser,
  type AutomationBackgroundController,
  type AutomationBackgroundResponse,
  type AutomationBackgroundTab,
  type AutomationMessageSender,
} from "./automation_background.ts";

const activityUrl = "https://totale.rosettastone.com/course/course-1/unit/1/PATH_123";
const nextActivityUrl = "https://totale.rosettastone.com/course/course-1/unit/1/PATH_456";
const tabId = 7;

type MessageListener = (
  message: unknown,
  sender: AutomationMessageSender,
  sendResponse: (response: AutomationBackgroundResponse) => void,
) => boolean | void;

interface Harness {
  api: AutomationBackgroundBrowser;
  controller: AutomationBackgroundController;
  local: Map<string, unknown>;
  tabs: Map<number, AutomationBackgroundTab>;
  updates: Array<{ tabId: number; properties: { autoDiscardable?: boolean } }>;
  scriptQueries: string[];
  activeRuns: Map<number, { documentUrl: string; lease: boolean; state: string }>;
  setBeforeGet(callback: () => Promise<void>): void;
  setUpdateFailure(error: Error): void;
  messageListener(): MessageListener | undefined;
}

function assert(condition: unknown, message: string): asserts condition {
  if (!condition) throw new Error(message);
}

function harness(): Harness {
  const local = new Map<string, unknown>();
  const tabs = new Map<number, AutomationBackgroundTab>([[tabId, {
    id: tabId,
    url: activityUrl,
    autoDiscardable: true,
  }]]);
  const updates: Array<{ tabId: number; properties: { autoDiscardable?: boolean } }> = [];
  const scriptQueries: string[] = [];
  const activeRuns = new Map<number, { documentUrl: string; lease: boolean; state: string }>();
  let beforeGet = async (): Promise<void> => {};
  let updateFailure: Error | undefined;
  let registeredMessageListener: MessageListener | undefined;
  const api: AutomationBackgroundBrowser = {
    runtime: {
      onMessage: {
        addListener(listener) {
          registeredMessageListener = listener;
        },
      },
    },
    tabs: {
      async get(id) {
        await beforeGet();
        const tab = tabs.get(id);
        if (tab === undefined) throw new Error(`Missing tab ${id}`);
        return tab;
      },
      async query() {
        return [...tabs.values()];
      },
      async update(id, properties) {
        const tab = tabs.get(id);
        if (tab === undefined) throw new Error(`Missing tab ${id}`);
        if (updateFailure !== undefined) throw updateFailure;
        updates.push({ tabId: id, properties: { ...properties } });
        if (properties.autoDiscardable !== undefined) tab.autoDiscardable = properties.autoDiscardable;
        return tab;
      },
      onUpdated: { addListener() {} },
      onRemoved: { addListener() {} },
    },
    storage: {
      local: {
        async get(keys) {
          if (keys === null) return Object.fromEntries(local);
          return local.has(keys) ? { [keys]: local.get(keys) } : {};
        },
        async set(items) {
          for (const [key, value] of Object.entries(items)) local.set(key, value);
        },
        async remove(key) {
          local.delete(key);
        },
      },
    },
    scripting: {
      async executeScript({ target, args }) {
        scriptQueries.push(args[0]);
        const state = activeRuns.get(target.tabId);
        return [{
          result: state?.documentUrl === args[0] && state.lease &&
            (state.state === "running" || state.state === "saving"),
        }];
      },
    },
  };
  const controller = createAutomationBackgroundController(api);
  return {
    api,
    controller,
    local,
    tabs,
    updates,
    scriptQueries,
    activeRuns,
    setBeforeGet(callback) {
      beforeGet = callback;
    },
    setUpdateFailure(error) {
      updateFailure = error;
    },
    messageListener() {
      return registeredMessageListener;
    },
  };
}

function sender(documentUrl = activityUrl): AutomationMessageSender {
  return { frameId: 0, url: documentUrl, tab: { id: tabId } };
}

function message(active: boolean, documentUrl = activityUrl): unknown {
  return { type: AutomationBackgroundMessageType, active, documentUrl };
}

async function send(h: Harness, active: boolean, documentUrl = activityUrl): Promise<void> {
  const operation = h.controller.onMessage(message(active, documentUrl), sender(documentUrl));
  assert(operation !== null, "The valid top-frame lifecycle message was rejected");
  await operation;
}

function protectionKey(id = tabId): string {
  return `${AutomationBackgroundStoragePrefix}${id}`;
}

Deno.test("protects a running activity once and restores the original tab setting", async () => {
  const h = harness();
  await send(h, true);
  assert(h.tabs.get(tabId)?.autoDiscardable === false, "The active tab was not protected");
  assert(h.updates.length === 1 && h.updates[0].properties.autoDiscardable === false, "Protection was not applied exactly once");
  assert(h.local.has(protectionKey()), "The original tab state was not persisted");

  await send(h, true);
  assert(h.updates.length === 1, "A duplicate active event repeated the tabs.update call");
  await send(h, false);
  assert(h.tabs.get(tabId)?.autoDiscardable === true, "The original true setting was not restored");
  assert(!h.local.has(protectionKey()), "The completed protection record was not removed");
  assert(h.updates.length === 2 && h.updates[1].properties.autoDiscardable === true, "Restoration did not use the saved original setting");
});

Deno.test("preserves an originally false auto-discardable setting", async () => {
  const h = harness();
  h.tabs.get(tabId)!.autoDiscardable = false;
  await send(h, true);
  assert(h.updates.length === 0, "An already protected tab received an unnecessary update");
  await send(h, false);
  assert(h.tabs.get(tabId)?.autoDiscardable === false, "The original false setting was not preserved");
  assert(h.updates.length === 0, "Restoring false used an unnecessary update");
  assert(!h.local.has(protectionKey()), "The inactive lease record was not deleted");
});

Deno.test("pause and stop inactive states restore the original tab setting", async () => {
  for (const terminalState of ["paused", "stopped"]) {
    const h = harness();
    await send(h, true);
    await send(h, false);
    assert(h.tabs.get(tabId)?.autoDiscardable === true, `${terminalState} did not restore the tab setting`);
    assert(!h.local.has(protectionKey()), `${terminalState} retained a protection record`);
  }
});

Deno.test("navigation restores the old tab setting and tab close removes its record", async () => {
  const h = harness();
  await send(h, true);
  const tab = h.tabs.get(tabId)!;
  tab.url = nextActivityUrl;
  await h.controller.onUpdated(tabId, { status: "loading", url: nextActivityUrl }, tab);
  assert(tab.autoDiscardable === true, "Navigation did not restore the protected tab");
  assert(!h.local.has(protectionKey()), "Navigation left the old document's protection record");

  await send(h, true, nextActivityUrl);
  assert(tab.autoDiscardable === false, "The new document was not protected");
  await h.controller.onRemoved(tabId);
  assert(!h.local.has(protectionKey()), "Closing the tab left a persisted protection record");
});

Deno.test("rejects invalid senders and ignores stale old-document inactive messages", async () => {
  const h = harness();
  await send(h, true);
  const tab = h.tabs.get(tabId)!;
  tab.url = nextActivityUrl;
  await send(h, true, nextActivityUrl);
  const before = h.updates.length;

  const rejected = [
    { ...sender(nextActivityUrl), frameId: 1 },
    { ...sender(nextActivityUrl), url: activityUrl },
    { ...sender(nextActivityUrl), tab: { id: undefined } },
    { ...sender(nextActivityUrl), tab: { id: 7.5 } },
  ];
  for (const invalidSender of rejected) {
    assert(h.controller.onMessage(message(false, nextActivityUrl), invalidSender) === null, "An invalid sender was accepted");
  }
  assert(h.controller.onMessage(message(false, "https://tracking.rosettastone.com/PATH_456"), sender()) === null, "A non-native URL was accepted");

  await send(h, false, activityUrl);
  assert(tab.autoDiscardable === false, "A stale old-document inactive message released the new protection");
  const storedProtection = h.local.get(protectionKey());
  assert(typeof storedProtection === "object" && storedProtection !== null &&
    "documentUrl" in storedProtection && storedProtection.documentUrl === nextActivityUrl, "The current document protection was replaced");
  assert(h.updates.length === before, "Rejected or stale messages changed the tab");
});

Deno.test("restart reconciliation preserves only an exact active native run", async () => {
  const h = harness();
  h.tabs.get(tabId)!.autoDiscardable = false;
  h.local.set(protectionKey(), { documentUrl: activityUrl, autoDiscardable: true });
  h.local.set("unrelated-user-setting", "preserved");
  h.activeRuns.set(tabId, { documentUrl: activityUrl, lease: true, state: "running" });

  await createAutomationBackgroundController(h.api).reconcile();
  assert(h.tabs.get(tabId)?.autoDiscardable === false, "Reconciliation released the exact active run");
  assert(h.local.has(protectionKey()), "Reconciliation discarded the active run's original tab state");
  assert(h.scriptQueries.length === 1 && h.scriptQueries[0] === activityUrl, "Reconciliation did not query MAIN for the exact document");

  h.activeRuns.set(tabId, { documentUrl: activityUrl, lease: true, state: "paused" });
  await createAutomationBackgroundController(h.api).reconcile();
  assert(h.tabs.get(tabId)?.autoDiscardable === true, "A paused run remained protected after worker restart");
  assert(!h.local.has(protectionKey()), "A stale paused protection record was retained");
  assert(h.local.get("unrelated-user-setting") === "preserved", "Reconciliation overwrote unrelated local storage");
});

Deno.test("serializes overlapping activation and deactivation operations", async () => {
  const h = harness();
  const getGate = Promise.withResolvers<void>();
  const getStarted = Promise.withResolvers<void>();
  let delayFirstGet = true;
  h.setBeforeGet(async () => {
    if (!delayFirstGet) return;
    delayFirstGet = false;
    getStarted.resolve();
    await getGate.promise;
  });

  const activation = h.controller.onMessage(message(true), sender());
  assert(activation !== null, "The activation message was rejected");
  await getStarted.promise;
  const deactivation = h.controller.onMessage(message(false), sender());
  assert(deactivation !== null, "The deactivation message was rejected");
  getGate.resolve();
  await Promise.all([activation, deactivation]);
  assert(h.tabs.get(tabId)?.autoDiscardable === true, "The overlapping pause lost to the older activation");
  assert(!h.local.has(protectionKey()), "The overlapping pause retained an active record");
});
Deno.test("propagates tab update failures and keeps the original state recoverable", async () => {
  const h = harness();
  const failure = new Error("tab update was rejected");
  h.setUpdateFailure(failure);
  const operation = h.controller.onMessage(message(true), sender());
  assert(operation !== null, "The valid active message was rejected");
  const actual = await operation.then(() => null, (error: unknown) => error);
  assert(actual === failure, "The controller replaced the underlying tab update error");
  assert(h.local.has(protectionKey()), "A failed protection update lost its saved original setting");
});

Deno.test("frozen notifications preserve protection without unsupported updates", async () => {
  const h = harness();
  await send(h, true);
  let tab = h.tabs.get(tabId)!;
  await h.controller.onUpdated(tabId, { frozen: true }, { ...tab, frozen: true });
  assert(tab.autoDiscardable === false, "A frozen notification released activity protection");
  assert(h.updates.length === 1, "The worker attempted an unsupported frozen tabs.update");
  assert(h.local.has(protectionKey()), "A frozen notification removed the active protection record");

  h.tabs.set(tabId, { ...tab, frozen: true });
  await createAutomationBackgroundController(h.api).reconcile();
  assert(h.scriptQueries.length === 0, "Startup waited on a MAIN probe for a frozen tab");
  assert(h.tabs.get(tabId)?.autoDiscardable === false, "Frozen reconciliation released persisted protection");
  assert(h.local.has(protectionKey()), "Frozen reconciliation discarded the persisted protection record");

  h.activeRuns.set(tabId, { documentUrl: activityUrl, lease: true, state: "paused" });
  tab = { ...h.tabs.get(tabId)!, frozen: false };
  h.tabs.set(tabId, tab);
  await h.controller.onUpdated(tabId, { frozen: false }, tab);
  assert(h.scriptQueries.length === 1, "Thaw did not trigger a read-only status reconciliation");
  assert(tab.autoDiscardable === true && !h.local.has(protectionKey()), "Thaw did not restore the stale protection");
});

Deno.test("a frozen replacement document releases the old protection without probing it", async () => {
  const h = harness();
  await send(h, true);
  h.tabs.set(tabId, { ...h.tabs.get(tabId)!, url: nextActivityUrl, frozen: true });
  await createAutomationBackgroundController(h.api).reconcile();
  assert(h.tabs.get(tabId)?.autoDiscardable === true, "The replacement document inherited the old run's protection");
  assert(!h.local.has(protectionKey()), "The old run's protection record survived replacement");
  assert(h.scriptQueries.length === 0, "Reconciliation waited on an unrelated frozen document");
});

Deno.test("runtime listener acknowledges completed protection operations", async () => {
  const h = harness();
  const controller = setupAutomationBackgroundListener(h.api);
  await controller.reconcile();
  const listener = h.messageListener();
  assert(listener !== undefined, "The runtime message listener was not installed");
  const responseResult = Promise.withResolvers<AutomationBackgroundResponse>();
  const returned = listener(message(true), sender(), responseResult.resolve);
  assert(returned === true, "The runtime listener did not keep the asynchronous response channel open");
  const result = await responseResult.promise;
  assert(result.success, "The listener failed a successful protection operation");
});

