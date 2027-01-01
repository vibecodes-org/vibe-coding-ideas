// Gets a board freeze report out (card 677c6ddf). A plain request, not a
// server action, and kept in this tab's storage until the server has it, so a
// dead connection or a reload doesn't lose it.

import { sendFetch } from "./requests";
import type { FreezeReport } from "./report";

const QUEUE_KEY = "vc-board-freeze-reports";
const ENDPOINT = "/api/client-freeze";
const MAX_QUEUED = 5;
const TIMEOUT_MS = 15_000;
const RETRY_MS = 30_000;
const MAX_RETRIES = 5;

let memory: FreezeReport[] = [];
let sending = false;
let retries = 0;
let retryTimer: ReturnType<typeof setTimeout> | undefined;

function read(): FreezeReport[] {
  try {
    const saved = JSON.parse(window.sessionStorage.getItem(QUEUE_KEY) ?? "[]") as unknown;
    return Array.isArray(saved) ? (saved as FreezeReport[]) : [];
  } catch {
    return memory;
  }
}

function write(queue: FreezeReport[]) {
  memory = queue.slice(-MAX_QUEUED);
  try {
    window.sessionStorage.setItem(QUEUE_KEY, JSON.stringify(memory));
  } catch {
    /* storage blocked: the copy in memory still goes out */
  }
}

export function queueReport(report: FreezeReport) {
  write([...read(), report]);
  retries = 0;
  void sendQueued();
}

export async function sendQueued() {
  if (sending) return;
  sending = true;
  clearTimeout(retryTimer);
  try {
    for (let next = read()[0]; next; next = read()[0]) {
      const giveUp = new AbortController();
      const timer = setTimeout(() => giveUp.abort(), TIMEOUT_MS);
      let done = false;
      try {
        const res = await sendFetch().call(window, ENDPOINT, {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify(next),
          keepalive: true,
          signal: giveUp.signal,
        });
        // 4xx means it will never be accepted; anything else is worth another try.
        done = res.ok || (res.status >= 400 && res.status < 500);
      } catch {
        /* offline, blocked or timed out: stays queued */
      } finally {
        clearTimeout(timer);
      }
      if (!done) {
        if (retries++ < MAX_RETRIES) retryTimer = setTimeout(() => void sendQueued(), RETRY_MS);
        return;
      }
      const sentId = next.id;
      write(read().filter((r) => r.id !== sentId));
    }
  } finally {
    sending = false;
  }
}

export function stopSending() {
  clearTimeout(retryTimer);
}
