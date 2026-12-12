import { DOMParser, parseHTML } from "npm:linkedom@0.18.12";
import { readCurriculumPage, type PageReadResult } from "./curriculum_page.ts";

function assert(condition: unknown, message: string): asserts condition {
  if (!condition) throw new Error(message);
}

function assertEquals<T>(actual: T, expected: T): void {
  if (actual !== expected) {
    throw new Error(`Expected ${String(expected)}, got ${String(actual)}`);
  }
}

type TestPage = {
  document: Document;
  window: Window & typeof globalThis;
  cards: HTMLElement[];
  /** Path props of the committed tree, mutable to simulate a re-render. */
  paths: { id: string; course: string; timeEstimate?: number }[];
};

function makePage(ids: string[]): TestPage {
  const cardMarkup = ids.map((id) =>
    `<article data-qa="path-badge"><span>${id.startsWith("PATH_784") ? "Listening · 15 minutes" : "Grammar · 15 minutes"}</span><button>Start</button></article>`
  ).join("");
  const { document, window } = parseHTML(`
    <main>
      <div data-qa="course-menu-container">
        <span data-qa="unit_number">Unit 1</span>
        <span data-qa="courseTitle">Foundations</span>
        <button data-qa="lesson-number-2" aria-selected="true">Lesson 2</button>
      </div>
      ${cardMarkup}
    </main>
  `);
  const cards = Array.from(document.querySelectorAll<HTMLElement>('[data-qa="path-badge"]'));
  return { document, window, cards, paths: [] };
}

const course = "SK-ESC-L1-NA-PE-NA-NA-Y-3";
const trackingUrl = "https://tracking.rosettastone.com/ee/ce/test-org/";

function makeState(): unknown {
  return {
    app: {
      core: {
        trackingService: {
          url: trackingUrl,
          userId: "user-123",
          accessKey: "access-456",
        },
      },
    },
    courseData: {
      productId: course,
      courseData: {
        [course]: {
          unit: [{
            index: 1,
            lesson: [
              { index: 1, path: [{ id: "PATH_78441059", type: "Listening", timeEstimate: 10 }] },
              {
                index: 2,
                path: [
                  { id: "PATH_78483702", type: "Listening", timeEstimate: 60 },
                  { id: "PATH_61824656", type: "Grammar", timeEstimate: 15 },
                ],
              },
              { index: 3, path: [{ id: "PATH_OTHER_LESSON", type: "Writing", timeEstimate: 30 }] },
            ],
          }, {
            index: 2,
            lesson: [{
              index: 1,
              path: [
                { id: "PATH_UNIT2_GRAMMAR", type: "Grammar", timeEstimate: 30 },
                { id: "PATH_NO_ESTIMATE", type: "Unknown" },
              ],
            }],
          }],
        },
      },
    },
  };
}

function installPage(page: TestPage, state: unknown): () => void {
  const store = { getState: () => state };
  const ids = ["PATH_78441059", "PATH_78483702", "PATH_61824656"];
  page.paths = page.cards.map((_, index) => ({
    id: ids[index],
    course,
    timeEstimate: index === 0 ? 30 : index === 1 ? 45 : undefined,
  }));
  const cardFibers = page.cards.map((card, index) => ({
    memoizedProps: { path: page.paths[index] },
    child: { memoizedProps: {}, stateNode: card, child: null, sibling: null },
    sibling: null as unknown,
  }));
  cardFibers.forEach((fiber, index) => { fiber.sibling = cardFibers[index + 1] ?? null; });
  const hostRoot = { memoizedProps: null, child: { memoizedProps: { store }, child: cardFibers[0] ?? null, sibling: null } };
  const container = page.document.querySelector("main");
  assert(container !== null, "fixture should have a React container");
  Object.defineProperty(container, "__reactContainer$test", { configurable: true, value: { stateNode: { current: hostRoot } } });
  // Reused DOM nodes keep a stale alternate that still carries the previous lesson's props.
  page.cards.forEach((card, index) => {
    const stale = { memoizedProps: { path: { id: ids[ids.length - 1 - index], course } }, return: null };
    Object.defineProperty(card, "__reactFiber$test", { configurable: true, value: stale });
  });

  const oldDocument = globalThis.document;
  const oldLocation = globalThis.location;
  const oldGetComputedStyle = globalThis.getComputedStyle;
  const oldParser = globalThis.DOMParser;
  const oldButton = globalThis.HTMLButtonElement;
  const oldFetch = globalThis.fetch;
  Object.defineProperties(globalThis, {
    document: { configurable: true, value: page.document },
    location: { configurable: true, value: new URL(`https://totale.rosettastone.com/course/${course}`) },
    getComputedStyle: { configurable: true, value: page.window.getComputedStyle },
    DOMParser: { configurable: true, value: DOMParser },
    HTMLButtonElement: { configurable: true, value: page.window.HTMLButtonElement },
  });
  return () => {
    Object.defineProperties(globalThis, {
      document: { configurable: true, value: oldDocument },
      location: { configurable: true, value: oldLocation },
      getComputedStyle: { configurable: true, value: oldGetComputedStyle },
      DOMParser: { configurable: true, value: oldParser },
      HTMLButtonElement: { configurable: true, value: oldButton },
      fetch: { configurable: true, value: oldFetch },
    });
  };
}

async function runScanner(
  page: TestPage,
  state: unknown,
  fetchImpl: (input: RequestInfo | URL, init?: RequestInit) => Promise<Response>,
): Promise<PageReadResult> {
  const restore = installPage(page, state);
  Object.defineProperty(globalThis, "fetch", { configurable: true, value: fetchImpl });
  try {
    return await readCurriculumPage("counts");
  } finally {
    restore();
  }
}

Deno.test("reads recorded time by canonical path identity and keeps failures unavailable", async () => {
  const page = makePage(["PATH_78441059", "PATH_78483702", "PATH_61824656"]);
  const requests: { input: string; init?: RequestInit }[] = [];
  const xml = `<path_scores>
    <path_score><course>${course}</course><unit_index>1</unit_index><lesson_index>2</lesson_index><path_type>Listening</path_type><occurrence>2</occurrence><total_time>999999</total_time></path_score>
    <path_score><course>${course}</course><unit_index>1</unit_index><lesson_index>2</lesson_index><path_type>Listening</path_type><occurrence>1</occurrence><total_time>329562</total_time></path_score>
    <path_score><course>${course}</course><unit_index>1</unit_index><lesson_index>2</lesson_index><path_type>Grammar</path_type><occurrence>1</occurrence><total_time>0</total_time></path_score>
    <path_score><course>${course}</course><unit_index>1</unit_index><lesson_index>3</lesson_index><path_type>Grammar</path_type><occurrence>1</occurrence><total_time>60000</total_time></path_score>
    <path_score><course>${course}</course><unit_index>2</unit_index><lesson_index>2</lesson_index><path_type>Grammar</path_type><occurrence>1</occurrence><total_time>120000</total_time></path_score>
  </path_scores>`;
  const result = await runScanner(page, makeState(), async (input, init) => {
    requests.push({ input: String(input), init });
    return new Response(xml, { status: 200 });
  });
  assert(result.kind === "ok", "expected a curriculum snapshot");
  assertEquals(result.snapshot.activities[0].recordedTimeStatus, "not-recorded");
  assertEquals(result.snapshot.activities[0].activityId, "78441059");
  assertEquals(result.snapshot.activities[1].trackingIdentity?.unit_index, "1");
  assertEquals(result.snapshot.activities[1].trackingIdentity?.lesson_index, "2");
  assertEquals(result.snapshot.activities[1].trackingIdentity?.path_type, "Listening");
  assertEquals(result.snapshot.activities[1].recommendedMinutes, 15);
  assertEquals(result.snapshot.activities[1].recordedTimeMs, 329562);
  assertEquals(result.snapshot.activities[2].recordedTimeMs, 0);
  assertEquals(result.snapshot.activities[2].recordedTimeStatus, "recorded");
  assertEquals(JSON.stringify(result.snapshot.recordedTotals), JSON.stringify({ courseMs: 1_409_562, unitMs: 1_289_562, lessonMs: 329_562 }));
  assertEquals(requests.length, 1);
  assertEquals(requests[0].init?.method, "GET");
  assertEquals((requests[0].init?.headers as Record<string, string>)["X-ROSETTASTONE-PROTOCOL-VERSION"], "8");
  assert(!JSON.stringify(result).includes("access-456"), "credentials must not be returned");

  const httpFailure = await runScanner(page, makeState(), async () => new Response("", { status: 503 }));
  assert(httpFailure.kind === "ok", "HTTP failure should leave the catalog usable");
  assertEquals(httpFailure.snapshot.activities[1].recordedTimeStatus, "unavailable");
  assertEquals(httpFailure.snapshot.activities[1].recordedTimeMs, null);
  assertEquals(httpFailure.snapshot.recordedTotals, null);

  const xmlFailure = await runScanner(page, makeState(), async () =>
    new Response("<path_scores><path_score><course>x</course><unit_index>1</unit_index><lesson_index>1</lesson_index><path_type>Listening</path_type><occurrence>1</occurrence><total_time>-1</total_time></path_score></path_scores>", { status: 200 })
  );
  assert(xmlFailure.kind === "ok", "XML failure should leave the catalog usable");
  assertEquals(xmlFailure.snapshot.activities[2].recordedTimeStatus, "unavailable");
});

Deno.test("rejects a selection changed while the tracking request is pending", async () => {
  const page = makePage(["PATH_78441059", "PATH_78483702", "PATH_61824656"]);
  let release: (() => void) | undefined;
  const pending = new Promise<Response>((resolve) => {
    release = () => resolve(new Response("<path_scores/>", { status: 200 }));
  });
  const restore = installPage(page, makeState());
  Object.defineProperty(globalThis, "fetch", { configurable: true, value: () => pending });
  try {
    const reading = readCurriculumPage("counts");
    page.paths[1].id = "PATH_CHANGED";
    release?.();
    const result = await reading;
    assertEquals(result.kind, "error");
  } finally {
    restore();
  }
});

Deno.test("caps recorded totals at recommendations without changing raw activity time", async () => {
  const page = makePage(["PATH_78441059", "PATH_78483702", "PATH_61824656"]);
  page.cards[0].innerHTML = "<span>Listening</span><button>Start</button>";
  page.cards[1].innerHTML = "<span>Listening · 30 minutes</span><button>Start</button>";
  const rows = `<path_scores>
    <path_score><course>${course}</course><unit_index>1</unit_index><lesson_index>1</lesson_index><path_type>Listening</path_type><occurrence>1</occurrence><total_time>3600000</total_time></path_score>
    <path_score><course>${course}</course><unit_index>1</unit_index><lesson_index>2</lesson_index><path_type>Listening</path_type><occurrence>1</occurrence><total_time>3600000</total_time></path_score>
    <path_score><course>${course}</course><unit_index>1</unit_index><lesson_index>2</lesson_index><path_type>Grammar</path_type><occurrence>1</occurrence><total_time>600000</total_time></path_score>
    <path_score><course>${course}</course><unit_index>1</unit_index><lesson_index>3</lesson_index><path_type>Writing</path_type><occurrence>1</occurrence><total_time>3600000</total_time></path_score>
    <path_score><course>${course}</course><unit_index>2</unit_index><lesson_index>1</lesson_index><path_type>Grammar</path_type><occurrence>1</occurrence><total_time>3600000</total_time></path_score>
    <path_score><course>${course}</course><unit_index>2</unit_index><lesson_index>1</lesson_index><path_type>Grammar</path_type><occurrence>2</occurrence><total_time>1800000</total_time></path_score>
    <path_score><course>${course}</course><unit_index>2</unit_index><lesson_index>1</lesson_index><path_type>Unknown</path_type><occurrence>1</occurrence><total_time>3600000</total_time></path_score>
  </path_scores>`;
  const result = await runScanner(page, makeState(), async () =>
    new Response(rows, { status: 200 })
  );
  assert(result.kind === "ok", "expected a curriculum snapshot");
  assertEquals(result.snapshot.activities[0].recommendedMinutes, 30);
  assertEquals(result.snapshot.activities[0].recordedTimeMs, 3_600_000);
  assertEquals(result.snapshot.activities[1].recommendedMinutes, 30);
  assertEquals(result.snapshot.activities[1].recordedTimeMs, 3_600_000);
  assertEquals(result.snapshot.activities[2].recordedTimeMs, 600_000);
  assertEquals(JSON.stringify(result.snapshot.recordedTotals), JSON.stringify({
    courseMs: 13_200_000,
    unitMs: 6_000_000,
    lessonMs: 4_200_000,
  }));
});

Deno.test("uses the native recommendation when card text hides duration", async () => {
  const page = makePage(["PATH_78441059", "PATH_78483702", "PATH_61824656"]);
  page.cards[0].innerHTML = "<span>Listening</span><button>Start</button>";
  const result = await runScanner(page, makeState(), async () =>
    new Response(`<path_scores>
      <path_score><course>${course}</course><unit_index>1</unit_index><lesson_index>1</lesson_index><path_type>Listening</path_type><occurrence>1</occurrence><total_time>3600000</total_time></path_score>
    </path_scores>`, { status: 200 })
  );
  assert(result.kind === "ok", "expected a curriculum snapshot");
  assertEquals(result.snapshot.activities[0].recommendedMinutes, 30);
  assertEquals(result.snapshot.activities[0].recordedTimeMs, 3_600_000);
  assertEquals(JSON.stringify(result.snapshot.recordedTotals), JSON.stringify({
    courseMs: 1_800_000,
    unitMs: 1_800_000,
    lessonMs: 1_800_000,
  }));
});
