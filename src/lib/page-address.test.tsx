// Card 677c6ddf: opening a card changes the page's address. While a page refresh
// waited for its answer, that change froze every control on the page.
// Real Next router and real React here; only the network is made up.
import { useState } from "react";
import { useSearchParams } from "next/navigation";
import { screen, waitFor } from "@testing-library/react";
import { afterAll, afterEach, beforeAll, expect, it, vi } from "vitest";
import { startRouter, waiting } from "@/test/real-router";
import { pushAddress, replaceAddress } from "./page-address";

/** A board in miniature: a card opens in place and puts itself in the address. */
function Board() {
  const [open, setOpen] = useState(false);
  const toggle = (next: boolean) => {
    setOpen(next);
    replaceAddress(next ? "/board?taskId=1" : "/board");
  };
  return (
    <>
      <button onClick={() => toggle(true)}>Open card</button>
      <button onClick={() => pushAddress("/board?tab=agents")}>Agents tab</button>
      {open && <button onClick={() => toggle(false)}>Close card</button>}
      <output>{useSearchParams().toString()}</output>
    </>
  );
}

let router: Awaited<ReturnType<typeof startRouter>>;
const click = (name: string) => screen.getByRole("button", { name }).click();
const shown = (name: string) => screen.queryByRole("button", { name }) !== null;
const address = () => window.location.pathname + window.location.search;
const routerAddress = () => screen.getByRole("status").textContent;
/** Waits for a control to be on screen, or gone. */
const until = (name: string, there: boolean) => waitFor(() => expect(shown(name)).toBe(there));
const untilRouterAddress = (search: string) => waitFor(() => expect(routerAddress()).toBe(search));
/** A refresh whose page request has gone out and is waiting for its answer. */
const refresh = async () => {
  await router.refresh();
  await waitFor(() => expect(waiting).toHaveLength(1));
};

beforeAll(async () => {
  window.history.replaceState(null, "", "/board");
  router = await startRouter(async () => {
    const { PageAddressSync } = await import("@/components/layout/page-address-sync");
    return [<PageAddressSync key="sync" />, <Board key="board" />];
  });
  await until("Open card", true);
});
afterEach(async () => {
  while (waiting.length) await waiting[0].answer();
  if (shown("Close card")) click("Close card");
  replaceAddress("/board");
  await untilRouterAddress("");
});
afterAll(() => {
  router.stop();
  vi.unstubAllGlobals();
  vi.unstubAllEnvs();
});

it("a card opens and closes while a page refresh never gets an answer", async () => {
  await refresh();

  click("Open card");
  await until("Close card", true);
  expect(address()).toBe("/board?taskId=1");

  click("Close card");
  await until("Close card", false);
  expect(address()).toBe("/board");
});

it("the router learns of the open card once the answer comes", async () => {
  await refresh();
  click("Open card");
  await until("Close card", true);
  expect(routerAddress()).toBe("");

  await waiting[0].answer();
  await untilRouterAddress("taskId=1");
  expect(address()).toBe("/board?taskId=1");
  expect(shown("Close card")).toBe(true);
  // Back to normal: the router is told at once again.
  click("Close card");
  await untilRouterAddress("");
});

it("a second refresh before the first is answered changes nothing", async () => {
  await refresh();
  click("Open card");
  await until("Close card", true);
  await router.refresh();
  await waiting[0].answer();
  await waitFor(() => expect(waiting).toHaveLength(1)); // the second one's request
  expect(address()).toBe("/board?taskId=1");
  click("Close card");
  await until("Close card", false);
  await waiting[0].answer();
  await untilRouterAddress("");
  expect(address()).toBe("/board");
});

it("a board tab opened while waiting stays in the address, and Back undoes it", async () => {
  const before = window.history.length;
  await refresh();
  click("Agents tab");
  await waitFor(() => expect(address()).toBe("/board?tab=agents"));
  expect(window.history.length).toBe(before + 1);
  await waiting[0].answer();
  await untilRouterAddress("tab=agents");
  expect(address()).toBe("/board?tab=agents");
  window.history.back();
  await untilRouterAddress("");
  expect(address()).toBe("/board");
});

it("Back while still waiting isn't undone by the answer", async () => {
  await refresh();
  click("Agents tab");
  await waitFor(() => expect(address()).toBe("/board?tab=agents"));
  window.history.back();
  await waitFor(() => expect(address()).toBe("/board"));
  await waiting[0].answer();
  await untilRouterAddress("");
  expect(address()).toBe("/board");
});

it("a link followed while waiting wins over the card's address", async () => {
  await refresh();
  click("Open card");
  await router.push("/board?taskId=2");
  click("Close card");
  while (waiting.length) await waiting[0].answer();
  await untilRouterAddress("taskId=2");
  expect(address()).toBe("/board?taskId=2");
});

it("with no refresh waiting, the router is told straight away", async () => {
  click("Open card");
  await untilRouterAddress("taskId=1");
  expect(address()).toBe("/board?taskId=1");
});
