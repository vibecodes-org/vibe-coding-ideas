import {
  Suspense,
  createContext,
  startTransition,
  use,
  useContext,
  useLayoutEffect,
  useState,
  type ReactNode,
} from "react";
import { act, render } from "@testing-library/react";
import { vi } from "vitest";

/**
 * A stand-in for Next's router that keeps its timing: after a push the old
 * screen stays, and the transition stays pending, until the reply lands.
 *
 *   vi.mock("next/navigation", async () => (await import("@/test/fake-address")).navigationMock);
 */
interface Nav {
  params: URLSearchParams;
  wait?: Promise<void>;
}

const Params = createContext(new URLSearchParams());
let setNav: (nav: Nav) => void = () => {};
/** Every push so far; `arrive` delivers its reply. */
export const pushes: { url: string; arrive: () => Promise<void> }[] = [];

const paramsOf = (url: string) => new URLSearchParams(url.split("?")[1] ?? "");

export const push = vi.fn((url: string) => {
  let release: () => void = () => {};
  const wait = new Promise<void>((resolve) => (release = resolve));
  pushes.push({
    url,
    arrive: () =>
      act(async () => {
        release();
        await wait;
      }),
  });
  setNav({ params: paramsOf(url), wait });
});

export const navigationMock = {
  useRouter: () => ({ push }),
  useSearchParams: () => useContext(Params),
};

/** A navigation the screen did not start itself: the top bar, Back, a link. */
export function arriveFromElsewhere(url: string) {
  return act(async () => {
    startTransition(() => setNav({ params: paramsOf(url) }));
  });
}

function Screen({ nav, page }: { nav: Nav; page: (params: URLSearchParams) => ReactNode }) {
  if (nav.wait) use(nav.wait);
  return <Params value={nav.params}>{page(nav.params)}</Params>;
}

type Page = (params: URLSearchParams) => ReactNode;

function Address({ url, page, layout }: { url: string; page: Page; layout?: ReactNode }) {
  const [nav, set] = useState<Nav>(() => ({ params: paramsOf(url) }));
  useLayoutEffect(() => {
    setNav = set;
  }, []);
  return (
    <>
      {layout}
      <Suspense fallback={null}>
        <Screen nav={nav} page={page} />
      </Suspense>
    </>
  );
}

/** `layout` is what stays on screen around the page, such as the top bar. */
export function renderAt(url: string, page: Page, layout?: ReactNode) {
  pushes.length = 0;
  push.mockClear();
  return render(<Address url={url} page={page} layout={layout} />);
}
