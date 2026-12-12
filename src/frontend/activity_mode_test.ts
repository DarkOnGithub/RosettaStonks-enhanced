import { setActivityMode } from "./activity_mode.ts";
import {
  AutomationLeaseStorageKey, AutomationPendingTargetStorageKey, AutomationSettingStorageKey, ValidationLeaseStorageKey,
} from "../lib/activity_automation.ts";
import { PathScorePayloadEnabledStorageKey, PathScorePayloadSettingStorageKey, PathScorePendingTargetStorageKey } from "../lib/path_score.ts";
import {
  AutomationQueueErrorStorageKey,
  AutomationQueueSelectionStorageKey,
  AutomationQueueStorageKey,
} from "../lib/automation_queue.ts";

function assert(value: unknown, message: string): asserts value { if (!value) throw new Error(message); }

async function withPage(run: (page: { storage: Map<string, string>; preferences: Record<string, boolean>; writes: Record<string, unknown>[]; move(): void }) => Promise<void>): Promise<void> {
  const keys = ["browser", "location", "sessionStorage", "dispatchEvent"];
  const saved = new Map(keys.map((key) => [key, Object.getOwnPropertyDescriptor(globalThis, key)]));
  const storage = new Map<string, string>();
  const preferences = { [PathScorePayloadSettingStorageKey]: true, [AutomationSettingStorageKey]: false };
  const writes: Record<string, unknown>[] = [];
  const url = "https://totale.rosettastone.com/course/course";
  function install(key: string, value: unknown): void { Object.defineProperty(globalThis, key, { value, configurable: true, writable: true }); }
  install("location", new URL(url));
  install("sessionStorage", {
    getItem: (key: string) => storage.get(key) ?? null,
    setItem: (key: string, value: string) => storage.set(key, value),
    removeItem: (key: string) => storage.delete(key),
  });
  install("dispatchEvent", () => true);
  install("browser", {
    tabs: { get: () => Promise.resolve({ id: 1, url }) },
    scripting: { executeScript: (options: { func: (...args: unknown[]) => unknown; args: unknown[] }) => {
      const serialized = new Function(`return (${options.func.toString()})`)();
      return Promise.resolve([{ result: serialized(...options.args) }]);
    } },
    storage: { session: { set: (values: Record<string, unknown>) => { writes.push(values); Object.assign(preferences, values); return Promise.resolve(); } } },
  });
  try { await run({ storage, preferences, writes, move: () => install("location", new URL(`${url}/PATH_2`)) }); }
  finally {
    for (const [key, descriptor] of saved) {
      if (descriptor === undefined) delete (globalThis as Record<string, unknown>)[key];
      else Object.defineProperty(globalThis, key, descriptor);
    }
  }
}

Deno.test("switching modes atomically excludes the other preference and clears both prepared targets", async () => {
  await withPage(async ({ storage, preferences, writes }) => {
    for (const mode of ["automation", "top-up", "off"] as const) {
      storage.set(AutomationPendingTargetStorageKey, "old-auto");
      storage.set(PathScorePendingTargetStorageKey, "old-top-up");
      storage.set(AutomationQueueStorageKey, "old queue");
      storage.set(AutomationQueueErrorStorageKey, "old queue error");
      storage.set(PathScorePayloadEnabledStorageKey, "true");
      await setActivityMode(1, mode);
      assert(preferences[AutomationSettingStorageKey] === (mode === "automation"), "Wrong auto-completion preference");
      assert(preferences[PathScorePayloadSettingStorageKey] === (mode === "top-up"), "Wrong top-up preference");
      assert(!storage.has(AutomationPendingTargetStorageKey) && !storage.has(PathScorePendingTargetStorageKey), "Mode switch left a prior preparation armed");
      assert(!storage.has(AutomationQueueStorageKey) && !storage.has(AutomationQueueErrorStorageKey), "Mode switch left an old automation queue or error");
      assert(storage.get(PathScorePayloadEnabledStorageKey) === "false", "Preference switch itself enabled payload rewriting");
      const expectedSettingCount = mode === "automation" ? 2 : 3;
      assert(Object.keys(writes.at(-1)!).length === expectedSettingCount, "Preferences and queue selection were not saved atomically");
      if (mode !== "automation") {
        const selection = writes.at(-1)![AutomationQueueSelectionStorageKey];
        assert(Array.isArray(selection) && selection.length === 0, "Disabling automation did not clear the popup queue");
      }
    }
  });
});

Deno.test("mode switches cannot mutate preferences or preparations during automation, validation or navigation", async () => {
  for (const scenario of ["automation", "validation", "navigation"] as const) {
    await withPage(async ({ storage, preferences, writes, move }) => {
      storage.set(AutomationPendingTargetStorageKey, "prepared");
      if (scenario === "navigation") move();
      else storage.set(scenario === "automation" ? AutomationLeaseStorageKey : ValidationLeaseStorageKey, "owned");
      let failed = false;
      try { await setActivityMode(1, "automation"); } catch { failed = true; }
      assert(failed && writes.length === 0, "Unsafe mode change was accepted");
      assert(preferences[PathScorePayloadSettingStorageKey] && !preferences[AutomationSettingStorageKey], "Rejected switch changed preferences");
      assert(storage.get(AutomationPendingTargetStorageKey) === "prepared", "Rejected switch discarded the prepared target");
    });
  }
});
