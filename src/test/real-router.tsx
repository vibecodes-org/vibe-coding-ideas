// The real Next router on a made-up network: `refresh()` sends its page request,
// and `answer()` decides when it is answered. For faults that
// live in how the router and React take turns, which a stand-in can't show.
// One router per test file: Next keeps it in a module-level variable.
import Module, { createRequire } from "node:module";
import { startTransition, type ReactNode } from "react";
import { createRoot } from "react-dom/client";
import { vi } from "vitest";

const load = createRequire(import.meta.url);
const TREE = ["", { children: ["__PAGE__", {}] }, null, null, true];
const ANSWER_HEADERS = { get: (name: string) => (name === "content-type" ? "text/x-component" : null) };

interface Waiting {
  answer: (page?: ReactNode) => Promise<void>;
}

/** Page requests still waiting for an answer, oldest first. */
export const waiting: Waiting[] = [];
const pause = () => new Promise((resolve) => setTimeout(resolve, 50));

/** Next loads React's page decoder from a path only its own bundler knows. */
function giveNextItsDecoder() {
  const modules = Module as unknown as { _load: (name: string, ...rest: unknown[]) => unknown };
  const original = modules._load;
  modules._load = function (this: unknown, name, ...rest) {
    if (name === "react-server-dom-webpack/client") {
      return { createFromFetch: (reply: Promise<{ page: unknown }>) => reply.then((r) => r.page) };
    }
    return original.call(this, name, ...rest);
  };
}

/**
 * Puts a page on screen under the real router. Each refresh shows it again.
 * Import the page's own Next internals inside `getPage`: they can't load before this.
 */
export async function startRouter(getPage: () => Promise<ReactNode>) {
  vi.stubEnv("NODE_ENV", "production"); // otherwise Next adds its developer tools
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", false); // real timing, not act()'s
  giveNextItsDecoder();
  const { createMutableActionQueue, publicAppRouterInstance } = load(
    "next/dist/client/components/app-router-instance"
  );
  const { createInitialRouterState } = load(
    "next/dist/client/components/router-reducer/create-initial-router-state"
  );
  const AppRouter = load("next/dist/client/components/app-router").default;
  const page = await getPage();
  load("next/dist/client/app-build-id").setAppBuildId("test");

  const flight = (shown: ReactNode) => [
    [TREE, [shown, { children: [<></>, {}, null, false, false] }, null, false, false], null, false],
  ];
  vi.stubGlobal("fetch", (url: URL) => {
    return new Promise((resolve) => {
      const entry: Waiting = {
        answer: async (shown = page) => {
          waiting.splice(waiting.indexOf(entry), 1);
          resolve({ ok: true, status: 200, url: url.href, body: {}, headers: ANSWER_HEADERS, redirected: false, page: { b: "test", f: flight(shown), S: false } });
          await pause();
        },
      };
      waiting.push(entry);
    });
  });

  const actionQueue = createMutableActionQueue(
    createInitialRouterState({
      navigatedAt: Date.now(),
      initialFlightData: flight(page),
      initialCanonicalUrlParts: ["", ""],
      initialRenderedSearch: "",
      location: window.location,
    }),
    null
  );
  const root = createRoot(document.body.appendChild(document.createElement("div")));
  root.render(<AppRouter actionQueue={actionQueue} globalErrorState={[() => null, null]} />);
  await pause();
  return {
    refresh: async () => {
      publicAppRouterInstance.refresh();
      await pause();
    },
    /** What following a link does. */
    push: async (url: string) => {
      startTransition(() => publicAppRouterInstance.push(url));
      await pause();
    },
    stop: () => root.unmount(),
  };
}
