"use client";

import { useContext, useEffect } from "react";
// Both are internal to Next: check them when upgrading it.
import { getCurrentAppRouterState } from "next/dist/client/components/app-router-instance";
import { GlobalLayoutRouterContext } from "next/dist/shared/lib/app-router-context.shared-runtime";
import { forgetUntoldAddress, routerDrawn } from "@/lib/page-address";

/** Tells `page-address.ts` what the router has drawn. Draws nothing itself. */
export function PageAddressSync() {
  const drawn = useContext(GlobalLayoutRouterContext);

  useEffect(() => routerDrawn(drawn.tree, getCurrentAppRouterState), [drawn]);

  useEffect(() => {
    // `switchBoardTab` sends a made-up popstate with no state; that isn't Back.
    const onPopState = (event: PopStateEvent) => {
      if (event.state) forgetUntoldAddress();
    };
    window.addEventListener("popstate", onPopState);
    return () => window.removeEventListener("popstate", onPopState);
  }, []);

  return null;
}
