// Team chat hand-over (card 1158, stage 2b), the Mac app's side: tell the site this session's state,
// and when a team chat message is waiting for it, type it at a safe moment, exactly once.
//
// Everything that touches the world is passed in, so the tests drive it with fakes. The text of a
// message, the session token and the session value are never logged: only ids and outcomes.
//
// The order, every time something might have changed (the relay's nudge, connecting, each turn end,
// waking, and every 5 minutes):
//   1. check in: "ready", "busy" (open, not safe this second) or "not_ready", the app's version, the Mac's name, the conversation id
//   2. if ready and the site says something is waiting: check again, then CLAIM (the database picks
//      the oldest waiting message and gives it out exactly once)
//   3. type it (peer.typeChat re-checks after the claim and again before Enter)
//   4. report what happened: passed, unsure (never sent again; passed later if its own prompt turns up),
//      refused (can never be typed, e.g. too long) or not_typed (back to waiting)

/**
 * @param {{
 *   post: (body: object) => Promise<{ ok: boolean, status: number, json: any }>,
 *   peer: { chatReady: () => { ok: true } | { ok: false, why: string },
 *           typeChat: (text: string) => Promise<{ outcome: "typed" } | { outcome: "unsure" } | { outcome: "not_typed", why: string }> },
 *   appVersion: string,
 *   machine: () => string | null,
 *   conversationId: () => string | null,
 *   resumed: boolean,
 *   log?: (level: string, msg: string, extra?: object) => void,
 * }} deps
 */
export function createChatHandover(deps) {
  const log = deps.log ?? (() => {});
  let running = false;
  let again = false;
  // A message is waiting on the site and this session wasn't free for it: tick() looks again.
  let waiting = false;

  // A resumed session whose conversation id we don't know can't be matched to its old row: it waits.
  function readiness() {
    if (deps.resumed && !deps.conversationId()) return { ok: false, why: "not_ready" };
    return deps.peer.chatReady();
  }

  async function checkIn(r) {
    const res = await deps.post({
      action: "check",
      appVersion: deps.appVersion,
      machine: deps.machine(),
      conversationId: deps.conversationId(),
      // ready: safe to type now. busy: open and able, just not this second (working, a question, words
      // being typed). not_ready: cannot take messages at all. The site keeps busy sessions in its list.
      state: r.ok ? "ready" : r.why === "not_ready" ? "not_ready" : "busy",
    });
    if (!res.ok) {
      log("warn", "chat check-in failed", { status: res.status });
      return null;
    }
    return { ready: res.json?.ready === true, pending: res.json?.pending === true };
  }

  async function runOnce() {
    const r0 = readiness();
    const c = await checkIn(r0);
    if (!c) return;
    waiting = c.pending;
    if (!c.ready || !c.pending) return;
    // A fresh look right before claiming: the check-in may be a moment old.
    const r1 = readiness();
    if (!r1.ok) return;
    waiting = false;
    const claim = await deps.post({ action: "claim" });
    if (!claim.ok) {
      log("warn", "chat claim failed", { status: claim.status });
      return;
    }
    const h = claim.json?.handover;
    if (!h || typeof h.id !== "string" || typeof h.claimId !== "string" || typeof h.text !== "string") return;
    let outcome;
    try {
      // If the message's own prompt shows up after we gave up waiting, tell the site once: it was passed.
      outcome = await deps.peer.typeChat(h.text, () => {
        deps.post({ action: "report", handoverId: h.id, claimId: h.claimId, result: "passed" }).then(
          (r) => log(r.ok ? "info" : "warn", "chat message confirmed late", { status: r.status }),
          (e) => log("warn", "late chat confirmation failed", { err: String(e?.name || "error") }),
        );
      });
    } catch (e) {
      // We can't tell whether anything was typed: never resend.
      log("warn", "typing a chat message failed", { err: String(e?.name || "error") });
      outcome = { outcome: "unsure" };
    }
    const result = outcome.outcome === "typed" ? "passed" : outcome.outcome === "unsure" ? "unsure" : outcome.outcome === "refused" ? "refused" : "not_typed";
    const body = { action: "report", handoverId: h.id, claimId: h.claimId, result };
    if (result === "not_typed") waiting = true;
    if (result === "not_typed" || result === "refused") body.reason = outcome.why;
    // Told twice at most: a report that never arrives leaves the claim to run out as "unsure" on the site.
    let rep = await deps.post(body);
    if (!rep.ok && rep.status !== 404) rep = await deps.post(body);
    log(rep.ok ? "info" : "warn", "chat message handled", { result, status: rep.status });
  }

  const api = {
    /** Something may have changed. Runs one at a time; a call during a run schedules one more. */
    async poke() {
      if (running) {
        again = true;
        return;
      }
      running = true;
      try {
        do {
          again = false;
          try {
            await runOnce();
          } catch (e) {
            log("warn", "chat hand-over check failed", { err: String(e?.name || "error") });
          }
        } while (again);
      } finally {
        running = false;
      }
    },
    /** Every few seconds. Asks the site nothing unless a message is waiting and this session just became free. */
    tick() {
      if (waiting && !running && readiness().ok) return api.poke();
    },
    /** The person typed in this session themselves. */
    async ownerSpoke() {
      try {
        const res = await deps.post({ action: "ownerSpoke" });
        if (!res.ok) log("warn", "owner-spoke report failed", { status: res.status });
      } catch (e) {
        log("warn", "owner-spoke report failed", { err: String(e?.name || "error") });
      }
    },
    /** This session can't take chat messages (hooks didn't start, or it's closing). */
    async notReady() {
      try {
        await checkIn({ ok: false, why: "not_ready" });
      } catch (e) {
        log("warn", "chat check-in failed", { err: String(e?.name || "error") });
      }
    },
  };
  return api;
}
