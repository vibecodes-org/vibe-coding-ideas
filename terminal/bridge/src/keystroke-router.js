// Card 1145: where one whole keystroke frame from the page goes. ONE frame in the
// private carry-on envelope is a request to the peer bridge and is NEVER written
// to the terminal; a malformed envelope is dropped; anything else is typed as before.
import { looksLikeCarryOnRequest, parseCarryOnRequest } from "../../shared/carry-on-frames.mjs";

/**
 * @param {{
 *   typed: string,
 *   peerBridge: { handleInput: (s: string) => void, requestCarryOn: (r: any) => Promise<void>, cancelCarryOn: (id: string, at: number) => void } | null,
 *   writeTerm: (s: string) => void,
 *   sendStatus: (f: { stepId: string, at: number, s: string }) => void,
 *   log?: (level: string, msg: string, extra?: object) => void,
 * }} a
 * @returns {"request" | "dropped" | "typed"}
 */
export function routeKeystrokes({ typed, peerBridge, writeTerm, sendStatus, log = () => {} }) {
  if (looksLikeCarryOnRequest(typed)) {
    const req = parseCarryOnRequest(typed);
    if (!req) {
      log("warn", "malformed carry-on request dropped");
      return "dropped";
    }
    if (!peerBridge) {
      sendStatus({ stepId: req.stepId, at: req.at, s: "refused" });
      return "request";
    }
    log("debug", "carry-on request", { kind: req.kind, mode: req.mode });
    if (req.kind === "cancel") peerBridge.cancelCarryOn(req.stepId, req.at);
    else peerBridge.requestCarryOn(req).catch((e) => log("warn", "carry-on request failed", { err: String(e?.message || e) }));
    return "request";
  }
  peerBridge?.handleInput(typed);
  writeTerm(typed);
  return "typed";
}
