"use client";

import { startTransition, useEffect, useRef, useState } from "react";
import { startBoardFreezeRecorder } from "@/lib/board-freeze/recorder";

const PROBE_MS = 500;

/**
 * Records when this board stops responding (card 677c6ddf). Draws nothing and
 * fixes nothing; see src/lib/board-freeze/recorder.ts.
 */
export function BoardFreezeRecorder({ ideaId }: { ideaId: string }) {
  const [click, setClick] = useState(0);
  const [background, setBackground] = useState(0);
  const shown = useRef({ click: 0, background: 0 });

  useEffect(() => {
    shown.current = { click, background };
  }, [click, background]);

  useEffect(() => {
    let asked = 0;
    // Ask React for one normal and one background update, and see which arrive.
    return startBoardFreezeRecorder(ideaId, async () => {
      const mine = ++asked;
      setClick(mine);
      startTransition(() => setBackground(mine));
      await new Promise((done) => setTimeout(done, PROBE_MS));
      return { screenUpdates: shown.current.click === mine, backgroundUpdates: shown.current.background === mine };
    });
  }, [ideaId]);

  return null;
}
