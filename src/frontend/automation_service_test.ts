import {
  AutomationHookKey,
  type AutomationCommand,
  type AutomationStatus,
} from "../lib/activity_automation.ts";
import { AutomationQueueErrorStorageKey, AutomationQueueStorageKey } from "../lib/automation_queue.ts";
import { AutomationService } from "./automation_service.ts";

const activityUrl = "https://totale.rosettastone.com/course/course-1/unit/1/PATH_123";

interface TestOptions {
  pageUrl?: string;
  tabUrl?: string;
  previousDocumentUrl?: string;
  previousState?: AutomationStatus["state"];
  installHook?: boolean;
}

interface TestHarness {
  scripts: string[];
  pageCommands: AutomationCommand[];
  storage: Map<string, string>;
}

function assert(condition: unknown, message: string): asserts condition {
  if (!condition) throw new Error(message);
}

async function withAutomationEnvironment(
  options: TestOptions,
  run: (harness: TestHarness) => Promise<void>,
): Promise<void> {
  const originals = new Map<string, PropertyDescriptor | undefined>();
  function install(name: string, value: unknown): void {
    originals.set(name, Object.getOwnPropertyDescriptor(globalThis, name));
    Object.defineProperty(globalThis, name, { value, writable: true, configurable: true });
  }

  const scripts: string[] = [];
  const pageCommands: AutomationCommand[] = [];
  const storage = new Map<string, string>();
  const pageUrl = options.pageUrl ?? activityUrl;
  const tabUrl = options.tabUrl ?? activityUrl;
  if (options.installHook) {
    install(AutomationHookKey, {
      activity: () => undefined,
      command: async (command: AutomationCommand): Promise<AutomationStatus> => {
        pageCommands.push(command);
        let state: AutomationStatus["state"] = "running";
        if (command.action === "status") state = options.previousState ?? "running";
        else if (command.action === "pause") state = "paused";
        else if (command.action === "stop") state = "stopped";
        return {
          state,
          documentUrl: command.action === "status"
            ? options.previousDocumentUrl ?? command.expectedUrl ?? activityUrl
            : command.expectedUrl ?? activityUrl,
          activityId: "activity-1",
          exerciseIndex: 1,
          exerciseCount: 2,
          stepId: "step-1",
          elapsedMs: 0,
          durationMs: 60_000,
          targetTotalTimeMs: 90_000,
          recordedTimeMs: 30_000,
          remainingMs: 60_000,
          error: null,
        };
      },
    });
  } else {
    install(AutomationHookKey, undefined);
  }
  install("sessionStorage", {
    getItem: (key: string) => storage.get(key) ?? null,
    setItem: (key: string, value: string) => { storage.set(key, value); },
    removeItem: (key: string) => { storage.delete(key); },
  });
  install("location", new URL(pageUrl));
  install("browser", {
    tabs: {
      query: async () => [{ id: 7, url: tabUrl }],
      get: async (id: number) => ({ id, url: tabUrl }),
    },
    scripting: {
      executeScript: async (settings: {
        func?: (...args: unknown[]) => unknown;
        args?: unknown[];
        files?: string[];
      }) => {
        if (settings.files !== undefined) {
          scripts.push(...settings.files);
          return [{ result: undefined }];
        }
        if (settings.func === undefined) throw new Error("Expected a page function.");
        const serialized = new Function(`return (${settings.func.toString()})`)() as (...args: unknown[]) => unknown;
        return [{ result: await serialized(...(settings.args ?? [])) }];
      },
    },
  });

  try {
    await run({ scripts, pageCommands, storage });
  } finally {
    for (const [name, descriptor] of originals) {
      if (descriptor === undefined) delete (globalThis as Record<string, unknown>)[name];
      else Object.defineProperty(globalThis, name, descriptor);
    }
  }
}

async function expectError(action: () => Promise<unknown>, expectedText: string): Promise<void> {
  let message = "";
  try {
    await action();
  } catch (error) {
    message = error instanceof Error ? error.message : String(error);
  }
  assert(message.includes(expectedText), `Expected error containing ${expectedText}, got ${message}`);
}

Deno.test("automation controls require preparation instead of manual starts, reject stale URLs and inject a missing hook once", async () => {
  await withAutomationEnvironment({ installHook: true }, async ({ pageCommands }) => {
    const service = new AutomationService();
    await expectError(() => service.command({ action: "start" }), "Prepare an activity card");
    assert(pageCommands.length === 0, "Manual starting bypassed target preparation.");
    await service.command({ action: "status" });
    assert((await service.command({ action: "pause" }))?.state === "paused", "Pause no longer works.");
    assert((await service.command({ action: "resume" }))?.state === "running", "Resume no longer works.");
    assert((await service.command({ action: "stop" }))?.state === "stopped", "Stop no longer works.");
  });

  await withAutomationEnvironment({ pageUrl: `${activityUrl}?changed=true`, installHook: true }, async ({ pageCommands, scripts }) => {
    const service = new AutomationService();
    await expectError(
      () => service.command({ action: "status" }),
      "URL changed",
    );
    assert(pageCommands.length === 0, "A stale page URL reached the automation hook.");
    assert(scripts.length === 0, "The stale page received an injected hook bundle.");
  });

  await withAutomationEnvironment({}, async ({ pageCommands, scripts }) => {
    const service = new AutomationService();
    await expectError(
      () => service.command({ action: "status" }),
      "automation hook is unavailable",
    );
    assert(scripts.length === 1 && scripts[0] === "dist/path_score_hook.js", "The existing hook bundle was not injected exactly once.");
    assert(pageCommands.length === 0, "A missing hook received a command.");
  });
});
Deno.test("terminal status from an earlier URL does not block a new activity", async () => {
  const nextUrl = activityUrl.replace("PATH_123", "PATH_456");
  await withAutomationEnvironment({
    pageUrl: nextUrl,
    tabUrl: nextUrl,
    previousDocumentUrl: activityUrl,
    previousState: "completed",
    installHook: true,
  }, async () => {
    const service = new AutomationService();
    assert(await service.command({ action: "status" }) === null, "Old terminal status was not ignored.");
    await expectError(() => service.command({ action: "start" }), "Prepare an activity card");
  });

});
Deno.test("automation status returns queue titles and queue errors from the activity page", async () => {
  await withAutomationEnvironment({ installHook: true }, async ({ storage }) => {
    storage.set(AutomationQueueStorageKey, JSON.stringify([
      { title: "First", targetTotalTimeMs: 600_000, expectedWaitMs: 120_000 },
      { title: "Second", targetTotalTimeMs: 300_000 },
    ]));
    storage.set(AutomationQueueErrorStorageKey, "Queue stopped after an error.");
    const service = new AutomationService();
    await service.command({ action: "status" });
    const queueInfo = service.queueInfo();
    assert(queueInfo.queue.map((item) => item.title).join(" → ") === "First → Second", "The page queue titles were not returned.");
    assert(queueInfo.queue.map((item) => item.waitMs).join(",") === "120000,300000", "Queue waits must prefer the planned wait and fall back to the target.");
    assert(queueInfo.queueError === "Queue stopped after an error.", "The page queue error was not returned.");
  });
});
