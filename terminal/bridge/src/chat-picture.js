// The `picture` command's sender (card 1162, stage 3). A session runs
// `vibecodes-msg picture <file> ["caption"]`; the mailbox hands the request here, and this posts the
// picture into the session's own project chat through the site's chat-picture door, with the
// session's own token. Everything it needs is passed in, so it is tested with fakes.
//
// Nothing here logs the caption, the file path or the upload link: only sizes, kinds and outcomes.

import fsp from "node:fs/promises";
import path from "node:path";
import { sniffPictureType } from "../../shared/picture-sniff.mjs";

export const MAX_PICTURE_BYTES = 50 * 1024 * 1024;
/** The whole job must finish inside this, a little before the command stops waiting. */
const TOTAL_MS = 105_000;
const STEP_MS = 15_000;

/**
 * @param {{
 *   post: (body: object, opts: { timeoutMs: number }) => Promise<{ ok: boolean, status: number, json: any }>,
 *   put: (url: string, bytes: Buffer, contentType: string, opts: { timeoutMs: number }) => Promise<{ ok: boolean, status: number }>,
 *   log?: Function, now?: () => number, fs?: typeof fsp, totalMs?: number,
 * }} deps
 */
export function createPictureSender({ post, put, log = () => {}, now = Date.now, fs = fsp, totalMs = TOTAL_MS }) {
  /** @param {{ file: string, caption: string }} req @returns {Promise<{ status: "ok" | "error", body: string }>} */
  async function send(req) {
    const started = now();
    const left = () => Math.max(1000, totalMs - (now() - started));
    const fail = (body, outcome, extra = {}) => {
      log("info", "picture not posted", { outcome, ...extra });
      return { status: "error", body };
    };
    const couldnt = (why) => `Couldn't post the picture: ${why}. Nothing was posted.`;

    // 1. The file: a regular file (symlinks are followed first), not empty, not too big.
    let real;
    let st;
    try {
      real = await fs.realpath(req.file);
      st = await fs.stat(real);
    } catch {
      return fail(`There's no file at ${req.file}.`, "missing");
    }
    if (!st.isFile()) return fail("That isn't a file.", "not-file");
    if (st.size === 0) return fail("That file is empty.", "empty");
    if (st.size > MAX_PICTURE_BYTES) return fail("That picture is too big (50 MB at most).", "too-big", { bytes: st.size });

    // 2. The kind, from the first bytes.
    let type;
    try {
      const fh = await fs.open(real, "r");
      try {
        const head = Buffer.alloc(16);
        const { bytesRead } = await fh.read(head, 0, 16, 0);
        type = sniffPictureType(head.subarray(0, bytesRead));
      } finally {
        await fh.close();
      }
    } catch {
      return fail(couldnt("the file couldn't be read"), "read-failed");
    }
    if (!type) return fail("That file isn't a PNG, JPEG, GIF or WebP picture.", "not-picture", { bytes: st.size });
    const name = path.basename(real).slice(0, 100) || "picture";

    // 3. Ask the site for an upload link (a failed network try or a 5xx is tried once more).
    let link = null;
    for (let attempt = 0; attempt < 2 && !link; attempt++) {
      const r = await post({ action: "link", contentType: type, name, size: st.size }, { timeoutMs: Math.min(STEP_MS, left()) });
      if (r.ok && r.json?.ok && typeof r.json.path === "string" && typeof r.json.uploadUrl === "string") {
        link = r.json;
      } else if (r.status >= 400 && r.status < 500) {
        return fail(couldnt(siteWords(r)), "link-refused", { status: r.status });
      } else if (attempt === 1) {
        return fail(couldnt(siteWords(r)), "link-failed", { status: r.status });
      }
    }
    // The link must be a https address; the picture is sent nowhere else.
    let url;
    try {
      url = new URL(link.uploadUrl);
    } catch {
      return fail(couldnt("the site gave a bad upload link"), "bad-link");
    }
    if (url.protocol !== "https:") return fail(couldnt("the site gave an upload link that isn't secure"), "bad-link");

    // 4. Upload the bytes.
    let bytes;
    try {
      bytes = await fs.readFile(real);
    } catch {
      return fail(couldnt("the file couldn't be read"), "read-failed");
    }
    if (bytes.length !== st.size || sniffPictureType(bytes.subarray(0, 16)) !== type) {
      return fail(couldnt("the file changed while it was being read"), "changed");
    }
    let up;
    try {
      up = await put(url.toString(), bytes, type, { timeoutMs: Math.min(100_000, left()) });
    } catch {
      up = { ok: false, status: 0 };
    }
    if (!up.ok) return fail(couldnt(up.status ? `the upload was refused (${up.status})` : "the upload didn't finish"), "upload-failed", { bytes: st.size, status: up.status });

    // 5. Post it. NEVER tried again: a slow answer must not become a second post.
    const r = await post({ action: "post", path: link.path, name, caption: req.caption }, { timeoutMs: Math.min(STEP_MS, left()) });
    if (r.ok && r.json?.ok) {
      log("info", "picture posted", { bytes: st.size, type, outcome: "posted" });
      return { status: "ok", body: `Posted your picture to the team chat as ${r.json.postedAs} (message ${r.json.messageId}). It goes to Telegram too.` };
    }
    if (r.status >= 400 && r.status < 500) return fail(couldnt(siteWords(r)), "post-refused", { bytes: st.size, type, status: r.status });
    return fail(`Couldn't confirm the picture was posted (${siteWords(r)}). It may have been. Check the chat before trying again.`, "post-unsure", { bytes: st.size, type, status: r.status });
  }

  return { send };
}

/** A short reason for a failed call: the site's own words when it gave them. */
function siteWords(r) {
  if (typeof r.json?.error === "string" && r.json.error) {
    if (r.json.error === "session-not-live") return "this session has ended";
    return r.json.error.replace(/[.\s]+$/, "");
  }
  if (r.status === 0) return "the site couldn't be reached";
  if (r.status === 401) return "this session isn't signed in to the site any more";
  return `the site answered with an error (${r.status})`;
}
