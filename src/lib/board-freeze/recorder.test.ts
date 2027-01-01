import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { BUSY_MS, QUIET_MS, resetRecorderForTests, startBoardFreezeRecorder } from "./recorder";
import { resetRequestsForTests } from "./requests";
import { cleanFreezeReport, type FreezeReport } from "./report";

const ID = "62e57071-3645-422f-96c0-b2042e39e6dd";
const PATH = `/ideas/${ID}/board`;

// The real fetch under the recorder's wrapper. Reports are answered; everything else hangs.
const sent: FreezeReport[] = [];
let answer = 200;
const network = vi.fn((url: RequestInfo | URL, init?: RequestInit) => {
  if (String(url) !== "/api/client-freeze") return new Promise<Response>(() => {});
  sent.push(JSON.parse(String(init?.body)));
  return answer ? Promise.resolve(new Response("{}", { status: answer })) : Promise.reject(new TypeError("offline"));
});

// Long-work entries are fed in by hand: jsdom has no rendering to measure.
let feed: (entries: object[]) => void = () => {};
class FakeObserver {
  static supportedEntryTypes = ["long-animation-frame"];
  constructor(private cb: (list: { getEntries: () => object[] }) => void) {}
  observe({ type }: { type: string }) {
    if (type === "long-animation-frame") feed = (entries) => this.cb({ getEntries: () => entries });
  }
  disconnect() {}
}

let stop = () => {};
const probe = vi.fn(async () => ({ screenUpdates: true, backgroundUpdates: true }));
const start = () => (stop = startBoardFreezeRecorder(ID, probe, () => true));
const click = (id: string) => document.getElementById(id)!.click();
const wait = (ms: number) => vi.advanceTimersByTimeAsync(ms);

beforeEach(() => {
  vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout", "setInterval", "clearInterval", "Date", "performance"] });
  vi.stubGlobal("PerformanceObserver", FakeObserver);
  window.fetch = network as unknown as typeof fetch;
  sent.length = 0;
  answer = 200;
  network.mockClear();
  sessionStorage.clear();
  resetRecorderForTests();
  resetRequestsForTests();
  window.history.replaceState({}, "", PATH);
  document.body.innerHTML = `
    <main><button id="add">Secret button words</button><div id="text">Words</div><div id="out"></div>
      <button id="off" disabled>x</button><button id="tab" role="tab" aria-selected="true">x</button>
      <a id="same" href="${PATH}">x</a><button id="handle" style="cursor: grab">x</button><div id="submenu" role="menuitem" aria-expanded="true">x</div><a id="away" href="https://example.com/">x</a></main>
    <div data-terminal-dock="open"><button id="term">x</button><textarea id="term-input"></textarea></div>`;
});

afterEach(() => {
  stop();
  vi.restoreAllMocks();
  vi.useRealTimers();
  vi.unstubAllGlobals();
});

describe("dead clicks", () => {
  it("reports one click that changed nothing, without any words from the page", async () => {
    start();
    click("add");
    await wait(QUIET_MS + 50);
    expect(sent).toHaveLength(1);
    expect(sent[0]).toMatchObject({ kind: "dead_click", path: PATH, clickedTag: "button", clickedPlace: "board", terminalOpen: true, screenUpdates: true, requestSent: false, addressChanged: false, pagesWaiting: 0 });
    expect(JSON.stringify(sent)).not.toMatch(/secret|words/i);
    // Everything it sends is something the server will keep.
    expect(cleanFreezeReport(sent[0])).toEqual(sent[0]);
  });

  it("stays quiet when something on the page changes", async () => {
    start();
    click("add");
    document.getElementById("out")!.textContent = "opened";
    await wait(BUSY_MS * 2);
    expect(sent).toHaveLength(0);
  });

  it("isn't fooled by the terminal printing or a tooltip", async () => {
    start();
    click("add");
    document.querySelector("[data-terminal-dock]")!.append("output");
    const tip = document.createElement("div");
    tip.setAttribute("role", "tooltip");
    document.body.append(tip);
    await wait(QUIET_MS + 50);
    expect(sent).toHaveLength(1);
  });

  it("with a card open, ignores changes on the board behind it", async () => {
    document.body.insertAdjacentHTML("beforeend", `<div role="dialog"><button id="edit">x</button></div>`);
    start();
    click("edit");
    document.getElementById("out")!.textContent = "someone moved a card";
    await wait(QUIET_MS + 50);
    expect(sent).toHaveLength(1);
    expect(sent[0]).toMatchObject({ clickedPlace: "dialog", dialogsOpen: 1 });
  });

  it("counts a button that opens the file chooser", async () => {
    document.querySelector("main")!.insertAdjacentHTML("beforeend", `<input type="file" id="file" hidden>`);
    document.getElementById("add")!.addEventListener("click", () => click("file"));
    start();
    click("add");
    await wait(BUSY_MS * 2);
    expect(sent).toHaveLength(0);
  });

  it("with a card open, counts a pop-up message such as Copied", async () => {
    document.body.insertAdjacentHTML("beforeend", `<div role="dialog"><button id="copy">x</button></div><div><section aria-live="polite" id="messages"></section></div>`);
    start();
    click("copy");
    document.getElementById("messages")!.innerHTML = "<ol><li>Copied</li></ol>";
    await wait(BUSY_MS * 2);
    expect(sent).toHaveLength(0);
  });

  it.each(["text", "off", "tab", "same", "away", "term", "handle", "submenu"])("ignores a click on %s, which should do nothing here", async (id) => {
    document.addEventListener("click", (e) => e.preventDefault(), { once: true });
    start();
    click(id);
    await wait(BUSY_MS * 2);
    expect(sent).toHaveLength(0);
  });

  it("the freeze we reproduced: a page request hangs, the address changes, nothing is drawn", async () => {
    start();
    void window.fetch(PATH, { headers: { rsc: "1" } });
    await wait(4_000);
    document.getElementById("add")!.addEventListener("click", () => window.history.replaceState({}, "", `${PATH}?taskId=1`));
    probe.mockResolvedValueOnce({ screenUpdates: false, backgroundUpdates: false });
    click("add");
    await wait(QUIET_MS + 50);
    expect(sent).toHaveLength(0); // a slow reply gets longer
    await wait(BUSY_MS);
    expect(sent).toHaveLength(1);
    expect(sent[0]).toMatchObject({ addressChanged: true, addressChangedWhileWaiting: true, pagesWaiting: 1, screenUpdates: false });
    expect(sent[0].oldestPageMs).toBeGreaterThan(10_000);
    expect(JSON.stringify(sent[0])).not.toContain("taskId");
  });

  describe("what an annoyed person does next doesn't count as the page responding", () => {
    const main = () => document.querySelector("main")!;
    const act = (type: string, on: Element = main()) => on.dispatchEvent(new Event(type, { bubbles: true }));

    it("a scroll that had already happened before the click", async () => {
      start();
      main().scrollTop = 40;
      click("add");
      act("scroll");
      await wait(QUIET_MS + 50);
      expect(sent).toHaveLength(1);
    });

    it.each(["wheel", "touchmove", "keydown"])("scrolling by %s after the click", async (how) => {
      start();
      click("add");
      await wait(500);
      act(how);
      main().scrollTop = 40;
      act("scroll");
      await wait(QUIET_MS);
      expect(sent).toHaveLength(1);
    });

    it("clicking something else, which moves the cursor there", async () => {
      start();
      click("add");
      await wait(1_000);
      act("pointerdown", document.getElementById("handle")!);
      document.getElementById("handle")!.focus();
      click("handle");
      await wait(QUIET_MS);
      expect(sent).toHaveLength(1);
      expect(sent[0]).toMatchObject({ clicksWhileWaiting: 1, clickedTag: "button" });
    });

    it("but a click that makes the page scroll does", async () => {
      start();
      click("add");
      main().scrollTop = 40;
      act("scroll");
      await wait(BUSY_MS * 2);
      expect(sent).toHaveLength(0);
    });
  });

  describe("a hard refresh before the wait is over", () => {
    const arriveBy = (type: string) => vi.spyOn(performance, "getEntriesByType").mockReturnValue([{ type } as unknown as PerformanceEntry]);
    const leaveAndReturn = async (after: number, by: string) => {
      start();
      click("add");
      await wait(after);
      window.dispatchEvent(new Event("pagehide"));
      stop();
      resetRecorderForTests();
      arriveBy(by);
      start();
      await wait(50);
    };

    it("is reported on the next load, once", async () => {
      await leaveAndReturn(2_000, "reload");
      expect(sent).toHaveLength(1);
      expect(sent[0]).toMatchObject({ kind: "dead_click", reloadedWhileWaiting: true, clickedTag: "button", waitedMs: 2_000 });
      expect(cleanFreezeReport(sent[0])).toEqual(sent[0]);
      stop();
      resetRecorderForTests();
      start();
      await wait(50);
      expect(sent).toHaveLength(1);
    });

    it("says nothing when the click was only just made, or led to another page", async () => {
      await leaveAndReturn(300, "reload");
      stop();
      await leaveAndReturn(2_000, "navigate");
      expect(sent).toHaveLength(0);
    });
  });

  it("gets out while saves are stuck, and says so", async () => {
    start();
    void window.fetch(PATH, { method: "POST", headers: { "next-action": "abc" } });
    click("add");
    await wait(QUIET_MS + 50);
    expect(sent[0]).toMatchObject({ savesWaiting: 1, pagesWaiting: 0 });
  });

  it("reports a page left ignoring clicks", async () => {
    document.body.style.pointerEvents = "none";
    start();
    document.documentElement.click();
    await wait(QUIET_MS + 50);
    expect(sent[0]).toMatchObject({ kind: "dead_click", pageIgnoringClicks: true });
    document.body.style.pointerEvents = "";
  });

  it("notes a click cancelled before it reached the page", async () => {
    const block = (e: Event) => e.stopPropagation();
    document.addEventListener("click", block, true);
    start();
    click("add");
    await wait(QUIET_MS + 50);
    document.removeEventListener("click", block, true);
    expect(sent[0]).toMatchObject({ clickSwallowed: true });
  });

  it("sends at most one a minute and five per page load", async () => {
    start();
    for (let i = 0; i < 3; i++) {
      click("add");
      await wait(QUIET_MS + 50);
    }
    expect(sent).toHaveLength(1);
    for (let i = 0; i < 10; i++) {
      await wait(61_000);
      click("add");
      await wait(QUIET_MS + 50);
    }
    expect(sent).toHaveLength(5);
  });
});

describe("the terminal taking the cursor", () => {
  const card = `<div role="dialog"><button id="edit">x</button><textarea id="field"></textarea></div>`;
  it("is reported when it follows a click in a card", async () => {
    document.body.insertAdjacentHTML("beforeend", card);
    start();
    click("edit");
    document.getElementById("field")!.focus();
    document.getElementById("term-input")!.focus();
    await wait(50);
    expect(sent).toHaveLength(1);
    expect(sent[0]).toMatchObject({ kind: "focus_taken", focusBefore: "dialog:typing", focusAfter: "terminal:typing" });
  });
  it("is not reported when the person clicked the terminal", async () => {
    document.body.insertAdjacentHTML("beforeend", card);
    start();
    click("edit");
    document.getElementById("field")!.focus();
    document.getElementById("term-input")!.dispatchEvent(new Event("pointerdown", { bubbles: true }));
    document.getElementById("term-input")!.focus();
    await wait(5_000);
    expect(sent).toHaveLength(0);
  });
});

describe("lock-ups", () => {
  const frame = (ms: number, extra: object = {}) => ({ startTime: performance.now() - ms, duration: ms, blockingDuration: ms, scripts: [{ duration: ms, sourceURL: `${location.origin}/_next/static/chunks/a.js`, sourceFunctionName: "loop", invokerType: "event-listener", ...extra }] });

  it("reports once when the page was too busy for 5 seconds", async () => {
    start();
    feed([frame(7_000)]);
    feed([frame(600)]);
    await wait(1_000);
    expect(sent).toHaveLength(1);
    expect(sent[0]).toMatchObject({ kind: "locked_up", busyMs: 7_600, longestMs: 7_000, script: "/_next/static/chunks/a.js", scriptFunction: "loop", trigger: "event-listener" });
  });

  it("says what had the cursor, without any words from it", async () => {
    document.body.insertAdjacentHTML("beforeend", `<div role="dialog"><textarea id="field">Secret words</textarea></div>`);
    document.getElementById("field")!.focus();
    start();
    feed([frame(7_000)]);
    await wait(1_000);
    expect(sent[0]).toMatchObject({ kind: "locked_up", focusNow: "dialog:typing" });
    expect(JSON.stringify(sent)).not.toMatch(/secret|words/i);
    expect(cleanFreezeReport(sent[0])?.focusNow).toBe("dialog:typing");
  });

  it("ignores ordinary busy moments and a browser question waiting for an answer", async () => {
    start();
    feed([frame(900), frame(1_200)]);
    feed([frame(30_000, { pauseDuration: 29_900 })]);
    await wait(2_000);
    expect(sent).toHaveLength(0);
  });

  const beat = (over: object = {}) => sessionStorage.setItem("vc-board-freeze-beat", JSON.stringify({ at: performance.timeOrigin - 12_000, path: PATH, showing: true, state: { savesWaiting: 2 }, ...over }));

  it("reports one that only a reload ended, on the next load", async () => {
    beat();
    start();
    await wait(50);
    expect(sent).toHaveLength(1);
    expect(sent[0]).toMatchObject({ kind: "locked_up_until_reload", silentMs: 12_000, savesWaiting: 2 });
  });

  it("says what had the cursor in a lock-up that only a reload ended", async () => {
    document.getElementById("term-input")!.focus();
    start();
    await wait(4_000);
    const last = JSON.parse(sessionStorage.getItem("vc-board-freeze-beat")!);
    stop();
    beat({ state: last.state }); // the page hung, so its last sign of life is still there
    document.getElementById("add")!.focus();
    start();
    await wait(50);
    expect(sent).toHaveLength(1);
    expect(sent[0]).toMatchObject({ kind: "locked_up_until_reload", focusNow: "terminal:typing", terminalOpen: true });
    expect(cleanFreezeReport(sent[0])?.focusNow).toBe("terminal:typing");
  });

  it("still counts as locked up when the page only woke up to be reloaded", async () => {
    start();
    vi.setSystemTime(Date.now() + 30_000); // no timer got to run in that time
    window.dispatchEvent(new Event("pagehide"));
    expect(JSON.parse(sessionStorage.getItem("vc-board-freeze-beat")!).showing).toBe(true);
  });

  it("marks the page as fine when it is left normally", async () => {
    start();
    await wait(7_000);
    window.dispatchEvent(new Event("pagehide"));
    expect(JSON.parse(sessionStorage.getItem("vc-board-freeze-beat")!).showing).toBe(false);
  });

  it.each([
    ["a normal reload", { at: 0, ago: 1_000 }],
    ["a tab that was closed or hidden", { showing: false }],
    ["a page left for a long time", { at: 0, ago: 3_600_000 }],
  ])("says nothing after %s", async (_name, over) => {
    const { ago, ...rest } = over as { ago?: number; at?: number };
    beat(ago ? { at: performance.timeOrigin - ago } : rest);
    start();
    await wait(50);
    expect(sent).toHaveLength(0);
  });
});

describe("had the laptop just woken up", () => {
  const show = (state: "visible" | "hidden") => {
    vi.spyOn(document, "visibilityState", "get").mockReturnValue(state);
    document.dispatchEvent(new Event("visibilitychange"));
  };
  // Time passes with no timer running, as when the laptop sleeps or the browser suspends the tab.
  const nothingRunsFor = (ms: number) => vi.setSystemTime(Date.now() + ms);
  const HOUR = 3_600_000;
  const nextReport = async () => {
    click("add");
    await wait(QUIET_MS + 50);
    expect(sent).toHaveLength(1);
    // Everything about it is something the server will keep.
    expect(cleanFreezeReport(sent[0])).toEqual(sent[0]);
    return sent[0];
  };

  it("yes, after a sleep with the board on screen", async () => {
    start();
    await wait(4_000);
    nothingRunsFor(HOUR);
    await wait(4_000);
    const r = await nextReport();
    expect(r).toMatchObject({ secondsSinceWake: 5, longestGapSeconds: 3_602 });
    expect(r).not.toHaveProperty("wakeUncertain");
    expect(r).not.toHaveProperty("hiddenSeconds");
  });

  describe("after a sleep that began with the board already hidden, as when the screen goes off first", () => {
    const expected = { secondsSinceWake: 5, wakeUncertain: true, secondsSinceVisible: 5, hiddenSeconds: 3_610, longestGapSeconds: 3_602 };

    it("yes, when the timer runs before the board is shown", async () => {
      start();
      await wait(4_000);
      show("hidden");
      await wait(8_000);
      nothingRunsFor(HOUR);
      await wait(2_000);
      show("visible");
      await wait(2_000);
      expect(await nextReport()).toMatchObject(expected);
    });

    it("yes, when the board is shown before the timer runs", async () => {
      start();
      await wait(4_000);
      show("hidden");
      await wait(9_000);
      nothingRunsFor(HOUR);
      show("visible");
      await wait(2_000);
      expect(await nextReport()).toMatchObject({ ...expected, hiddenSeconds: 3_609, longestGapSeconds: 3_601 });
    });
  });

  it("yes, when the first thing the page hears on waking is that it is hidden", async () => {
    start();
    await wait(4_000);
    nothingRunsFor(HOUR);
    show("hidden");
    await wait(4_000);
    show("visible");
    await wait(2_000);
    expect(await nextReport()).toMatchObject({ secondsSinceWake: 9, wakeUncertain: true, hiddenSeconds: 4, longestGapSeconds: 3_600 });
  });

  it("no, after a plain switch to another tab, even a long one with its timers slowed to once a minute", async () => {
    start();
    show("hidden");
    for (let minute = 0; minute < 10; minute++) {
      nothingRunsFor(58_000);
      await wait(2_000);
    }
    nothingRunsFor(50_000);
    show("visible");
    await wait(2_000);
    const r = await nextReport();
    expect(r).not.toHaveProperty("secondsSinceWake");
    expect(r).not.toHaveProperty("wakeUncertain");
    expect(r).toMatchObject({ hiddenSeconds: 650, longestGapSeconds: 60, secondsSinceVisible: 5 });
  });

  it("no, after a long lock-up, which also stops the timer", async () => {
    start();
    await wait(3_900); // the timer is due as soon as the page recovers
    nothingRunsFor(30_000);
    feed([{ startTime: performance.now() - 30_000, duration: 30_000, blockingDuration: 30_000 }]);
    await wait(4_000);
    expect(sent[0]).toMatchObject({ kind: "locked_up", longestGapSeconds: 32 });
    expect(sent[0]).not.toHaveProperty("secondsSinceWake");
  });

  it("says it can't be sure in a browser that doesn't time lock-ups", async () => {
    vi.stubGlobal("PerformanceObserver", class { observe() { throw new TypeError("not supported"); } disconnect() {} });
    start();
    nothingRunsFor(HOUR);
    await wait(4_000);
    expect(await nextReport()).toMatchObject({ wakeUncertain: true });
  });

  it("starts the hidden facts again each time the board is hidden", async () => {
    start();
    show("hidden");
    nothingRunsFor(HOUR);
    await wait(2_000);
    show("visible");
    await wait(10_000);
    show("hidden");
    await wait(6_000);
    show("visible");
    expect(await nextReport()).toMatchObject({ secondsSinceWake: 19, hiddenSeconds: 6, longestGapSeconds: 2 });
  });
});

describe("getting the report out", () => {
  it("keeps it while offline and sends it when the connection returns", async () => {
    answer = 0;
    start();
    click("add");
    await wait(QUIET_MS + 50);
    expect(JSON.parse(sessionStorage.getItem("vc-board-freeze-reports")!)).toHaveLength(1);
    answer = 200;
    window.dispatchEvent(new Event("online"));
    await wait(50);
    expect(JSON.parse(sessionStorage.getItem("vc-board-freeze-reports")!)).toHaveLength(0);
    expect(sent.at(-1)).toEqual(sent[0]);
  });

  it("drops one the server will never accept", async () => {
    answer = 400;
    start();
    click("add");
    await wait(QUIET_MS + 50);
    expect(JSON.parse(sessionStorage.getItem("vc-board-freeze-reports")!)).toHaveLength(0);
  });

  it("stops everything when the board closes", async () => {
    start();
    click("add");
    stop();
    await wait(BUSY_MS * 2);
    expect(sent).toHaveLength(0);
  });
});

it("hands back the very same reply to every other request on the page", () => {
  const reply = Promise.resolve(new Response("x"));
  const plain = vi.fn(() => reply);
  window.fetch = plain as unknown as typeof fetch;
  start();
  const init = { method: "POST", headers: { "next-action": "a" } };
  expect(window.fetch("/x", init)).toBe(reply);
  expect(plain).toHaveBeenCalledWith("/x", init);
});

describe("counting requests when another tool on the page also wraps them", () => {
  const save = () => void window.fetch(PATH, { method: "POST", headers: { "next-action": "abc" } });
  const waitingSaves = async () => {
    click("add");
    await wait(BUSY_MS + 100);
    return sent[0].savesWaiting;
  };

  it("counts one save once after a second board is opened", async () => {
    start();
    const ours = window.fetch;
    window.fetch = (async (...args) => {
      await Promise.resolve();
      return ours(...args);
    }) as typeof fetch;
    stop();
    start();
    save();
    await wait(10);
    expect(await waitingSaves()).toBe(1);
    expect(network.mock.calls.filter(([url]) => String(url) === PATH)).toHaveLength(1);
  });

  it("starts counting again when that tool has put the original back", async () => {
    start();
    window.fetch = network as unknown as typeof fetch;
    stop();
    start();
    save();
    expect(await waitingSaves()).toBe(1);
  });
});
