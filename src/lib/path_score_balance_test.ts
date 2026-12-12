import { DOMParser } from "npm:linkedom@0.18.12";
import {
  installPathScoreHook,
  PathScoreDrainKey,
  PathScorePayloadEnabledStorageKey,
  PathScorePendingTargetStorageKey,
  PathScoreToggleEvent,
  type PathScoreHookHost,
  type PathScoreTimingTarget,
} from "./path_score.ts";
import { PathScoreVerificationStorageKey, type PathScoreVerification } from "./path_score_verification.ts";

(globalThis as Record<string, unknown>).DOMParser = DOMParser;
const scope = { course: "course-1", unit_index: "1", lesson_index: "2", path_type: "general", occurrence: "1" };
const base = "https://tracking.rosettastone.com/users/user-1/";
const query = new URLSearchParams({ ...scope, _method: "PUT" });
const scopeXml = Object.entries(scope).map(([field, value]) => `<${field}>${value}</${field}>`).join("");

class Storage {
  values = new Map<string, string>();
  getItem(key: string): string | null { return this.values.get(key) ?? null; }
  setItem(key: string, value: string): void { this.values.set(key, value); }
  removeItem(key: string): void { this.values.delete(key); }
}

interface Question {
  step: string;
  seen: number;
  stepTotal: number;
  activitySeen: number;
  delta?: number;
}
interface Write { body: string; delta: number }
interface Failure { commit: boolean; network?: boolean }

function assert(condition: unknown, message: string): void {
  if (!condition) throw new Error(message);
}

function number(body: string, field: string): number {
  return Number(new RegExp(`<${field}\\b[^>]*>(\\d+)</${field}>`).exec(body)?.[1]);
}

function setup(totalQuestions = 4, initialTime = 0, initialSeen = 0, targetTime = 240_003) {
  const storage = new Storage();
  const events = new Map<string, () => void>();
  const location = new URL("https://totale.rosettastone.com/course/course-1/unit/1/PATH_123");
  const backend = {
    totalTime: initialTime, seen: initialSeen, reads: 0,
    recordExists: true,
    writes: [] as Write[], stepWrites: [] as string[],
    failures: new Map<number, Failure>(), readFailures: new Set<number>(),
    beforeWrite: undefined as ((index: number) => Promise<void>) | undefined,
    beforeRead: undefined as ((index: number) => Promise<void>) | undefined,
  };
  const host: PathScoreHookHost = {
    location, sessionStorage: storage,
    navigator: { locks: { request: async (_name, callback) => await callback() } },
    history: {
      pushState(_data, _title, path): void { if (path !== undefined && path !== null) location.href = new URL(path, location).href; },
      replaceState(_data, _title, path): void { if (path !== undefined && path !== null) location.href = new URL(path, location).href; },
    },
    addEventListener(type, callback): void { events.set(type, callback); },
    async fetch(input, init): Promise<Response> {
      const request = input instanceof Request && init === undefined ? input : new Request(input, init);
      if (request.method === "GET") {
        backend.reads++;
        await backend.beforeRead?.(backend.reads);
        assert(request.cache === "no-store", "distribution used a cacheable baseline");
        if (backend.readFailures.has(backend.reads)) return new Response("unavailable", { status: 503 });
        if (!backend.recordExists) return new Response("<path_scores />");
        return new Response(`<path_scores><path_score>${scopeXml}<number_of_challenges>${totalQuestions}</number_of_challenges><score_correct>0</score_correct><score_incorrect>0</score_incorrect><score_skipped>${backend.seen}</score_skipped><complete>false</complete><total_time>${backend.totalTime}</total_time></path_score></path_scores>`);
      }
      const body = await request.text();
      if (new URL(request.url).pathname.endsWith("/path_step_scores")) {
        backend.stepWrites.push(body);
        return new Response("step saved");
      }
      const delta = number(body, "delta_time");
      backend.writes.push({ body, delta });
      const index = backend.writes.length;
      await backend.beforeWrite?.(index);
      const failure = backend.failures.get(index);
      if (failure === undefined || failure.commit) {
        backend.totalTime += Math.min(delta, 480_000);
        backend.seen = number(body, "score_skipped");
        backend.recordExists = true;
      }
      if (failure?.network) throw new Error("lost native timing response");
      return new Response(failure === undefined ? "saved" : "failed", { status: failure === undefined ? 200 : 500 });
    },
  };
  const target: PathScoreTimingTarget = {
    lessonKey: "lesson-1", activityId: "123", identity: scope,
    targetTotalTimeMs: targetTime, intentId: crypto.randomUUID(), expiresAt: Date.now() + 60_000,
  };
  storage.setItem(PathScorePayloadEnabledStorageKey, "true");
  storage.setItem(PathScorePendingTargetStorageKey, JSON.stringify(target));
  installPathScoreHook(host);
  let timestamp = 10_000;
  const packets: Array<{ stepUrl: string; stepBody: string; aggregateBody: string }> = [];
  async function saveAt(question: Question, stamp: number): Promise<Response> {
    const stepBody = `<path_step_score>${scopeXml}<path_step_media_id>${question.step}</path_step_media_id><number_of_challenges>${question.stepTotal}</number_of_challenges><score_correct>0</score_correct><score_incorrect>0</score_incorrect><score_skipped type="fmcp">${question.seen}</score_skipped><complete>${question.seen === question.stepTotal}</complete><updated_at>${stamp}</updated_at></path_step_score>`;
    const aggregateBody = `<path_score>${scopeXml}<number_of_challenges>${totalQuestions}</number_of_challenges><score_correct>0</score_correct><score_incorrect>0</score_incorrect><score_skipped type="fmcp">${question.activitySeen}</score_skipped><complete>false</complete><delta_time>${question.delta ?? 1_000}</delta_time><version>7</version><updated_at>${stamp}</updated_at></path_score>`;
    const stepUrl = `${base}path_step_scores?${query}&path_step_media_id=${question.step}`;
    packets.push({ stepUrl, stepBody, aggregateBody });
    const [, response] = await Promise.all([
      host.fetch(new Request(stepUrl, { method: "POST", body: stepBody })),
      host.fetch(new Request(`${base}path_scores?${query}`, { method: "POST", body: aggregateBody })),
    ]);
    return response;
  }
  function save(question: Question): Promise<Response> {
    const stamp = ++timestamp;
    return saveAt(question, stamp);
  }
  function evidence(): PathScoreVerification[] {
    return JSON.parse(storage.getItem(PathScoreVerificationStorageKey) ?? "[]");
  }
  return { host, backend, storage, events, save, saveAt, packets, evidence };
}
Deno.test("associates simultaneous same-timestamp native pairs with their submitted steps", async () => {
  const test = setup(2, 0, 0, 240_000);
  await Promise.all([
    test.saveAt({ step: "A", seen: 1, stepTotal: 1, activitySeen: 1 }, 77),
    test.saveAt({ step: "B", seen: 1, stepTotal: 1, activitySeen: 1 }, 77),
  ]);
  assert(test.backend.writes.length === 2, "lost a simultaneous aggregate save");
  assert(test.backend.writes.every(write => write.delta === 120_000), "same-timestamp pairs were not distributed independently");
  assert(test.backend.stepWrites.includes(test.packets[0].stepBody) && test.backend.stepWrites.includes(test.packets[1].stepBody), "lost a simultaneous native step save");
});

Deno.test("identical aggregate XML is cached per step identity", async () => {
  const test = setup(2, 0, 0, 240_000);
  await Promise.all([
    test.saveAt({ step: "A", seen: 1, stepTotal: 1, activitySeen: 1 }, 88),
    test.saveAt({ step: "B", seen: 1, stepTotal: 1, activitySeen: 1 }, 88),
  ]);
  assert(test.packets[0].aggregateBody === test.packets[1].aggregateBody, "test packets were not identical");
  assert(test.backend.writes.length === 2 && test.backend.writes.every(write => write.delta === 120_000), `identical XML reused the wrong step cache: ${test.backend.writes.map(write => write.delta).join(",")}`);
  await Promise.all([
    test.host.fetch(test.packets[0].stepUrl, { method: "POST", body: test.packets[0].stepBody }),
    test.host.fetch(`${base}path_scores?${query}`, { method: "POST", body: test.packets[0].aggregateBody }),
  ]);
  assert(test.backend.writes.length === 2, "replayed aggregate was credited twice");
});

Deno.test("aggregate-only zero initialization does not borrow an old group step", async () => {
  const test = setup(2, 0, 0, 240_000);
  await test.host.fetch(`${base}path_scores?${query}`, {
    method: "POST",
    body: `<path_score>${scopeXml}<number_of_challenges>2</number_of_challenges><score_correct>0</score_correct><score_incorrect>0</score_incorrect><score_skipped>0</score_skipped><complete>false</complete><delta_time>0</delta_time><updated_at>99</updated_at></path_score>`,
  });
  assert(test.backend.writes.length === 1 && test.backend.writes[0].delta === 0, "zero initialization was not forwarded natively");
  await test.saveAt({ step: "old-group", seen: 1, stepTotal: 1, activitySeen: 1 }, 99);
  assert(test.backend.writes.length === 2 && test.backend.writes[1].delta === 120_000, "timed save borrowed an unrelated zero initialization");
});


Deno.test("balances the scaled seventeen-group weighted zero-answer activity", async () => {
  const weights = [6, 6, 4, 3, 3, 3, 6, 4, 4, 4, 4, 4, 3, 3, 3, 3, 3];
  const test = setup(66, 0, 0, 240_000);
  for (const [index, weight] of weights.entries()) {
    await test.save({
      step: `scaled-${index}`,
      seen: 0,
      stepTotal: weight,
      activitySeen: 0,
    });
  }
  assert(test.backend.writes.length === weights.length, "created extra scaled activity writes");
  assert(test.backend.stepWrites.length === weights.length, "lost scaled native step writes");
  assert(test.backend.totalTime === 240_000, "scaled weighted activity missed the four-minute target");
});

Deno.test("balances four question saves to the exact cumulative target without extra posts", async () => {
  const test = setup();
  for (let index = 1; index <= 4; index++) {
    await test.save({ step: `step-${index}`, seen: 1, stepTotal: 1, activitySeen: index });
    assert(test.backend.writes.length === index, "created an extra artificial POST");
    assert(test.backend.totalTime < 240_003 || index === 4, "front-loaded the whole target");
  }
  assert(test.backend.totalTime === 240_003, "distribution did not conserve the target including millisecond remainder");
  const deltas = test.backend.writes.map(write => write.delta);
  assert(Math.max(...deltas) - Math.min(...deltas) <= 1, "contributions were not balanced");
  assert(test.backend.stepWrites.length === 4, "lost native question saves");
  for (let index = 0; index < 4; index++) {
    assert(test.backend.stepWrites[index] === test.packets[index].stepBody, "rewrote native step scores");
    assert(test.backend.writes[index].body.includes("<complete>false</complete>"), "forced activity completion");
    assert(number(test.backend.writes[index].body, "updated_at") === number(test.packets[index].aggregateBody, "updated_at"), "broke native step/aggregate save timestamp correlation");
  }
});

Deno.test("a group receives its full weighted share on its first answered save", async () => {
  const test = setup(4, 0, 0, 240_000);
  await test.save({ step: "A", seen: 1, stepTotal: 4, activitySeen: 1 });
  await test.save({ step: "A", seen: 2, stepTotal: 4, activitySeen: 2 });
  assert(test.backend.writes.map(write => write.delta).join() === "240000,1000", "split a group share across answer saves");
  assert(test.backend.totalTime === 240_000 + test.backend.writes[1].delta, "did not preserve the later native group save");
});

Deno.test("replaying complete multi-question groups credits each group once", async () => {
  const test = setup(8, 60_000, 8, 300_000);
  for (const step of ["A", "B"]) {
    for (let seen = 1; seen <= 4; seen++) await test.save({ step, seen, stepTotal: 4, activitySeen: 4 + seen });
  }
  assert(test.backend.writes.slice(0, 4).map(write => write.delta).join() === "120000,1000,1000,1000", "replayed the first group with artificial time");
  assert(test.backend.writes.slice(4).map(write => write.delta).join() === "117000,1000,1000,1000", "replayed the second group with artificial time");
  assert(test.backend.totalTime === 303_000, "did not preserve native replay elapsed time");
});

Deno.test("continuing a partially completed activity credits the remaining group once", async () => {
  const test = setup(8, 60_000, 4, 300_000);
  for (let seen = 1; seen <= 4; seen++) await test.save({ step: "B", seen, stepTotal: 4, activitySeen: 4 + seen });
  assert(test.backend.writes.map(write => write.delta).join() === "240000,1000,1000,1000", "split a partially completed group share across answers");
  assert(test.backend.totalTime === 303_000, "did not preserve native elapsed time after the group share");
});

Deno.test("failed timing save is carried to later distinct groups without an immediate retry", async () => {
  for (const failure of [{ commit: false }, { commit: true }, { commit: true, network: true }]) {
    const test = setup(4, 0, 0, 240_000);
    test.backend.failures.set(1, failure);
    try {
      const response = await test.save({ step: "A", seen: 1, stepTotal: 1, activitySeen: 1 });
      assert(response.status === 500, "hid failed native response");
    } catch (error) {
      assert(failure.network && error instanceof Error && error.message.includes("lost native timing response"), "unexpected save failure");
    }
    assert(test.backend.writes.length === 1, "immediately retried a failed timing write");
    const firstBody = test.packets[0].aggregateBody;
    try { await test.host.fetch(`${base}path_scores?${query}`, { method: "POST", body: firstBody }); }
    catch (error) { assert(failure.network, `unexpected retry failure: ${String(error)}`); }
    assert(test.backend.writes.length === 1, "exact retry sent another native timing request");
    for (const [index, step] of ["B", "C", "D"].entries()) {
      await test.save({ step, seen: 1, stepTotal: 1, activitySeen: index + 2 });
    }
    assert(test.backend.writes.length === 4 && test.backend.totalTime === 240_000, "lost time or double-credited a failed save");
    assert(test.backend.writes[1].delta === (failure.commit ? 60_000 : 80_000), "did not use actual fresh server time when redistributing");
    assert(test.evidence().at(-1)?.status === "verified", "future groups could not recover from a failed save");
  }
});

Deno.test("uncertain readback is reconciled on the next distinct group", async () => {
  const test = setup(4, 0, 0, 240_000);
  test.backend.readFailures.add(2);
  await test.save({ step: "A", seen: 1, stepTotal: 1, activitySeen: 1 });
  assert(test.backend.writes.length === 1 && test.backend.totalTime === 60_000, "retried an uncertain committed write");
  for (const [index, step] of ["B", "C", "D"].entries()) {
    await test.save({ step, seen: 1, stepTotal: 1, activitySeen: index + 2 });
  }
  assert(test.backend.writes.every(write => write.delta === 60_000), "double credited time after lost readback");
  assert(test.backend.totalTime === 240_000, "failed to reconcile through later groups");
});

Deno.test("new-timestamp repeated progress receives only native elapsed time", async () => {
  const test = setup(4, 0, 0, 240_000);
  await test.save({ step: "A", seen: 1, stepTotal: 1, activitySeen: 1 });
  await test.save({ step: "A", seen: 1, stepTotal: 1, activitySeen: 1, delta: 1_200 });
  for (const [index, step] of ["B", "C", "D"].entries()) {
    await test.save({ step, seen: 1, stepTotal: 1, activitySeen: index + 2 });
  }
  assert(test.backend.writes.map(write => write.delta).join() === "60000,1200,59600,59600,59600", "credited a repeated group twice");
  assert(test.backend.totalTime === 240_000, "failed to account for native elapsed time between groups");
});

Deno.test("zero-time progress is not inflated and its group share moves to later saves", async () => {
  const test = setup(4, 0, 0, 240_000);
  await test.save({ step: "A", seen: 1, stepTotal: 4, activitySeen: 1, delta: 0 });
  await test.save({ step: "A", seen: 2, stepTotal: 4, activitySeen: 2 });
  assert(test.backend.writes.slice(0, 2).map(write => write.delta).join() === "0,240000", "inflated a native zero-time save");
  assert(test.backend.writes.length === 2 && test.backend.totalTime === 240_000, "zero-time initialization prevented group completion");
  await test.save({ step: "A", seen: 3, stepTotal: 4, activitySeen: 3 });
  assert(test.backend.writes.at(-1)?.delta === 1_000, "artificially credited a later save in the visited group");
});

Deno.test("a failed final group reports a shortfall without forcing another request", async () => {
  const test = setup(4, 0, 0, 240_000);
  test.backend.failures.set(4, { commit: false });
  for (const [index, step] of ["A", "B", "C", "D"].entries()) {
    await test.save({ step, seen: 1, stepTotal: 1, activitySeen: index + 1 });
  }
  assert(test.backend.totalTime === 180_000 && test.backend.writes.length === 4, "forced a final catch-up POST");
  assert(test.evidence().at(-1)?.status === "failed", "claimed an uncredited final share was verified");
});

Deno.test("disable while an earlier contribution is pending preserves later native completion unchanged", async () => {
  const test = setup(4, 0, 0, 240_000);
  const arrived = Promise.withResolvers<void>();
  const release = Promise.withResolvers<void>();
  test.backend.beforeWrite = async index => { if (index === 1) { arrived.resolve(); await release.promise; } };
  const first = test.save({ step: "A", seen: 1, stepTotal: 4, activitySeen: 1 });
  await arrived.promise;
  test.storage.setItem(PathScorePayloadEnabledStorageKey, "false");
  test.events.get(PathScoreToggleEvent)?.();
  const next = test.save({ step: "A", seen: 2, stepTotal: 4, activitySeen: 2 });
  release.resolve();
  await Promise.all([first, next]);
  assert(test.backend.writes.length === 2 && test.backend.writes[1].delta === 1_000, "lost or inflated a native update after disabling");
});

Deno.test("failed first baseline defers credit and balances the actual deficit over later groups", async () => {
  const test = setup(4, 0, 0, 240_000);
  test.backend.readFailures.add(1);
  await test.save({ step: "A", seen: 1, stepTotal: 1, activitySeen: 1 });
  assert(test.backend.writes[0].delta === 1_000, "invented artificial time without a readable baseline");
  for (const [index, step] of ["B", "C", "D"].entries()) {
    await test.save({ step, seen: 1, stepTotal: 1, activitySeen: index + 2 });
  }
  assert(test.backend.totalTime === 240_000 && test.backend.writes.length === 4, "failed to carry the deficit to later real saves");
});

Deno.test("malformed exercise counters cannot trigger artificial credit", async () => {
  const test = setup(4, 0, 0, 240_000);
  await test.save({ step: "A", seen: 1, stepTotal: 0, activitySeen: 1 });
  assert(test.backend.writes.length === 1 && test.backend.writes[0].delta === 1_000, "guessed a share from malformed exercise metadata");
});

Deno.test("the per-save server cap never creates extra catch-up posts", async () => {
  const test = setup(3, 0, 0, 1_800_000);
  for (const [index, step] of ["A", "B", "C"].entries()) {
    await test.save({ step, seen: 1, stepTotal: 1, activitySeen: index + 1 });
  }
  assert(test.backend.writes.length === 3 && test.backend.writes[0].delta === 480_000, "split a capped save into extra artificial requests");
  assert(test.backend.writes.every(write => write.delta <= 480_000) &&
    test.backend.totalTime === test.backend.writes.reduce((sum, write) => sum + write.delta, 0) &&
    test.backend.totalTime < 1_800_000, "claimed an unreachable capped target was fully credited");
});

Deno.test("revisiting an already credited group preserves native elapsed time", async () => {
  const test = setup(8, 0, 0, 240_000);
  for (let seen = 1; seen <= 4; seen++) await test.save({ step: "A", seen, stepTotal: 4, activitySeen: seen });
  for (let seen = 1; seen <= 4; seen++) await test.save({ step: "A", seen, stepTotal: 4, activitySeen: seen });
  assert(test.backend.writes.slice(1, 8).every(write => write.delta === 1_000), "credited a replayed group with artificial time");
  for (let seen = 1; seen <= 4; seen++) await test.save({ step: "B", seen, stepTotal: 4, activitySeen: 4 + seen });
  assert(test.backend.writes[8].delta === 113_000, "did not allocate the distinct second group");
  assert(test.backend.totalTime === 243_000, "repeated groups did not preserve native elapsed time");
});

Deno.test("coalesced group progress receives one weighted share without extra posts", async () => {
  const test = setup(4, 0, 0, 240_000);
  for (const seen of [1, 3, 4]) await test.save({ step: "A", seen, stepTotal: 4, activitySeen: seen });
  assert(test.backend.writes.map(write => write.delta).join() === "240000,1000,1000", "split a group share across coalesced answers");
  assert(test.backend.totalTime === 242_000, "coalesced progress did not preserve native elapsed time");
});

Deno.test("consuming a response and replaying its native step/aggregate pair does not credit twice", async () => {
  const test = setup(4, 0, 0, 240_000);
  const response = await test.save({ step: "A", seen: 1, stepTotal: 4, activitySeen: 1 });
  assert(await response.text() === "saved", "lost the native response");
  const packet = test.packets[0];
  const [, repeated] = await Promise.all([
    test.host.fetch(packet.stepUrl, { method: "POST", body: packet.stepBody }),
    test.host.fetch(`${base}path_scores?${query}`, { method: "POST", body: packet.aggregateBody }),
  ]);
  assert(await repeated.text() === "saved" && test.backend.writes.length === 1, "retry lost its cached response or sent timing twice");
  test.storage.setItem(PathScorePayloadEnabledStorageKey, "false");
  test.events.get(PathScoreToggleEvent)?.();
  test.host.history.pushState(null, "", "/");
  await test.host.fetch(`${base}path_scores?${query}`, { method: "POST", body: packet.aggregateBody });
  assert(test.backend.writes.length === 1, "route or toggle change lost the exact-request replay guard");
});

Deno.test("a new activity initializes normally then reaches its prepared target in the same pass", async () => {
  const test = setup(4, 0, 0, 240_000);
  test.backend.recordExists = false;
  await test.save({ step: "A", seen: 1, stepTotal: 1, activitySeen: 1 });
  assert(test.backend.writes[0].delta === 1_000, "assumed a missing record was verified zero");
  assert(test.evidence()[0].beforeTotalTimeMs === null, "invented an initial server baseline");
  for (const [index, step] of ["B", "C", "D"].entries()) {
    await test.save({ step, seen: 1, stepTotal: 1, activitySeen: index + 2 });
  }
  assert(test.backend.totalTime === 240_000, "new activity still required a second pass for time credit");
  assert(test.backend.writes.length === 4 && test.backend.writes.slice(1).every(write => write.delta > 1_000), "did not balance credit over the remaining native saves");
});

Deno.test("answered then navigation saves consume one group share", async () => {
  const test = setup(8, 0, 0, 240_000);
  await test.save({ step: "A", seen: 1, stepTotal: 4, activitySeen: 1 });
  await test.save({ step: "A", seen: 0, stepTotal: 4, activitySeen: 1 });
  await test.save({ step: "B", seen: 0, stepTotal: 4, activitySeen: 1 });
  assert(test.backend.writes.map(write => write.delta).join() === "120000,1000,119000", "answered navigation double-counted or left group slots unconsumed");
  assert(test.backend.totalTime === 240_000, "answered then navigation flow missed its target");
});

Deno.test("credits each native navigation group once, after repeated zero initialization", async () => {
  const test = setup(4, 0, 0, 240_003);
  await test.save({ step: "A", seen: 0, stepTotal: 1, activitySeen: 0, delta: 0 });
  await test.save({ step: "A", seen: 0, stepTotal: 1, activitySeen: 0, delta: 0 });
  assert(test.backend.writes.map(write => write.delta).join() === "0,0", "inflated zero-time navigation initialization");
  for (const step of ["A", "B", "C", "D"]) {
    await test.save({ step, seen: 0, stepTotal: 1, activitySeen: 0, delta: 1_000 });
  }
  assert(test.backend.writes.length === 6, "created an extra navigation timing POST");
  assert(test.backend.totalTime === 240_003, "distinct navigation groups did not reach the prepared target");
  assert(test.backend.writes.slice(2).map(write => write.delta).join() === "60001,60001,60001,60000", "navigation shares were not weighted evenly");
  await test.save({ step: "A", seen: 0, stepTotal: 1, activitySeen: 0, delta: 1_000 });
  assert(test.backend.writes.at(-1)?.delta === 1_000, "replayed a visited navigation group with artificial time");
  assert(test.backend.totalTime === 241_003, "did not preserve natural elapsed time on navigation replay");
});

Deno.test("failed navigation timing carries its share to later distinct groups", async () => {
  const test = setup(4, 0, 0, 240_000);
  test.backend.failures.set(1, { commit: false });
  const first = await test.save({ step: "A", seen: 0, stepTotal: 1, activitySeen: 0, delta: 1_000 });
  assert(first.status === 500, "hid a failed navigation timing response");
  for (const step of ["B", "C", "D"]) {
    await test.save({ step, seen: 0, stepTotal: 1, activitySeen: 0, delta: 1_000 });
  }
  assert(test.backend.writes.length === 4, "retried a failed navigation timing save");
  assert(test.backend.writes.map(write => write.delta).join() === "60000,80000,80000,80000", "did not carry failed navigation budget");
  assert(test.backend.totalTime === 240_000, "later navigation groups did not recover the failed share");
});

Deno.test("new activity navigation baseline carries its first native share forward", async () => {
  const test = setup(4, 0, 0, 240_000);
  test.backend.recordExists = false;
  for (const step of ["A", "B", "C", "D"]) {
    await test.save({ step, seen: 0, stepTotal: 1, activitySeen: 0, delta: 1_000 });
  }
  assert(test.backend.writes.map(write => write.delta).join() === "1000,79667,79667,79666", "did not carry a missing new-activity baseline share");
  assert(test.backend.totalTime === 240_000, "new activity navigation did not reach its target");
});

Deno.test("drain completes an authorized pending save after leaving the path", async () => {
  const test = setup(4, 0, 0, 240_000);
  const arrived = Promise.withResolvers<void>();
  const release = Promise.withResolvers<void>();
  test.backend.beforeRead = async index => {
    if (index === 1) {
      arrived.resolve();
      await release.promise;
    }
  };
  const pending = test.save({ step: "A", seen: 1, stepTotal: 4, activitySeen: 1 });
  await arrived.promise;
  const drain = (test.host as unknown as Record<string, unknown>)[PathScoreDrainKey];
  assert(typeof drain === "function", "missing path score drain");
  const draining = (drain as (identity: typeof scope) => Promise<void>)(scope);
  test.host.history.pushState(null, "", "/");
  release.resolve();
  await Promise.all([pending, draining]);
  assert(test.backend.totalTime === 240_000, "drained save did not preserve the prepared target");
  assert(test.backend.stepWrites[0] === test.packets[0].stepBody, "drained save rewrote native step scores");
  assert(number(test.backend.writes[0].body, "score_skipped") === 1, "drained save changed native counters");
});

Deno.test("toggling timing off during drain leaves the pending save native-only", async () => {
  const test = setup(4, 0, 0, 240_000);
  const arrived = Promise.withResolvers<void>();
  const release = Promise.withResolvers<void>();
  test.backend.beforeRead = async index => {
    if (index === 1) {
      arrived.resolve();
      await release.promise;
    }
  };
  const pending = test.save({ step: "A", seen: 1, stepTotal: 4, activitySeen: 1 });
  await arrived.promise;
  const drain = (test.host as unknown as Record<string, unknown>)[PathScoreDrainKey];
  assert(typeof drain === "function", "missing path score drain");
  const draining = (drain as (identity: typeof scope) => Promise<void>)(scope);
  test.storage.setItem(PathScorePayloadEnabledStorageKey, "false");
  test.events.get(PathScoreToggleEvent)?.();
  release.resolve();
  await Promise.all([pending, draining]);
  assert(test.backend.totalTime === 1_000 && test.backend.writes[0].delta === 1_000, "toggle-off drain invented artificial time");
});
