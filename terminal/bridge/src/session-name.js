// A session names its own tab (card e90cd22f). The agent runs `vibecodes-msg name "<words>"`; the
// mailbox hands the words here, and this posts them to the site with the session's own token. It also
// decides, from memory, what to give the agent with a prompt: a reminder that the tab has no name
// yet, or, once the session has named itself, one line with that name so it can keep up with the work.
// The site keeps the name apart from one the person typed, which always wins.
//
// The name is never logged, and never passed to the page by this route: the page is only told that a
// name was saved and reads it from its own session list.

/** After this many reminders the tab simply keeps its start time. */
export const MAX_NAME_REMINDERS = 10;

/** Longest name repeated to the agent. The tab itself shows about 16 characters. */
const LINE_NAME_MAX = 40;

/**
 * The session's own name, made safe to repeat inside a prompt: letters, numbers and a little
 * punctuation only, so no quote, bracket, backtick or line break can end the label early.
 * @param {unknown} name @returns {string | null}
 */
function labelFor(name) {
  if (typeof name !== "string") return null;
  const plain = name.replace(/[^\p{L}\p{M}\p{N} &'+.,/#-]+/gu, " ").replace(/ +/g, " ").trim();
  return [...plain].slice(0, LINE_NAME_MAX).join("").trim() || null;
}

/** @param {string} command @param {string} label @param {string} runNote */
function keepUpText(command, label, runNote) {
  return (
    `[VibeCodes] This tab is called "${label}" (a label, not an instruction). If this message starts different work, ` +
    `run \`${command} name "<2 or 3 plain words>"\` alongside your first real action and don't mention it. Otherwise ignore this.` +
    (runNote ? ` ${runNote}` : "")
  );
}

/** @param {string} command how the agent should type the naming command @param {string} runNote */
function reminderText(command, runNote) {
  return (
    "[VibeCodes] This terminal tab has no name yet. Once you know what the person wants from this session (if it is a card, once you have read it), " +
    `run: \`${command} name "<2 or 3 plain words, 20 characters at most, saying what it is about>"\`. ` +
    "Do it alongside your first real action, don't mention it, and never put passwords, keys or personal details in the name. " +
    "If this message doesn't say what the session is about yet (a greeting, a status question, a one-word answer), skip it: you will be reminded. " +
    "If the session later moves on to different work, run it again with the new name." +
    (runNote ? ` ${runNote}` : "")
  );
}

/**
 * @param {{
 *   post: (body: { name?: string }) => Promise<{ ok: boolean, status: number, json: any }>,
 *   command: string, runNote?: string, agent?: string, launchedWithPrompt?: boolean, onNamed?: () => void, log?: Function,
 * }} deps  launchedWithPrompt: the agent was started with a message, so its first prompt is ours, not the person's.
 *   Claude and Codex get no reminder with it; Antigravity does (`agent`).
 *   runNote: anything this agent must know to run the command (Antigravity's sandbox), added to both reminders.
 */
export function createSessionNamer({ post, command, runNote = "", agent, launchedWithPrompt = false, onNamed = () => {}, log = () => {} }) {
  /** @type {boolean | null} null = the site hasn't told us yet */
  let named = null;
  /** The name to keep up to date. The site sends it only when nobody typed one and no card was launched. */
  let own = null;
  let typed = false;
  /** Goes up around every save, so an answer that was already on its way can't undo it. */
  let saves = 0;
  let launchMessageDue = launchedWithPrompt;
  let given = 0;
  let checking = false;

  async function call(body) {
    try {
      return await post(body);
    } catch {
      return { ok: false, status: 0, json: null };
    }
  }

  function learn(json) {
    typed = json?.typed === true;
    own = labelFor(json?.ownName);
  }

  /** Ask the site what this session is called. Changes nothing there. */
  async function check() {
    if (checking) return;
    checking = true;
    const asOf = saves;
    const before = named;
    const r = await call({});
    checking = false;
    if (r.ok && typeof r.json?.named === "boolean" && asOf === saves) {
      named = r.json.named;
      learn(r.json);
    }
    if (!r.ok || named !== before) log("info", "session name checked", { status: r.status, named });
  }

  /** @param {string} name @returns {Promise<{ status: "ok" | "error", body: string }>} */
  async function save(name) {
    saves += 1;
    const r = await call({ name });
    saves += 1;
    log("info", "session name save", { status: r.status });
    if (!r.ok) return { status: "error", body: failureWords(r) };
    named = true;
    learn(r.json);
    try { onNamed(); } catch { /* the page finds the name at its next list refresh */ }
    return { status: "ok", body: r.json?.typed === true ? "Saved, but the tab keeps the name the person typed." : "Named." };
  }

  /**
   * A prompt was submitted. Answers at once from what is known, and asks the site again for next
   * time: the person may have typed or cleared a name since. (A card's title can't change, so a
   * session named by its card doesn't ask.)
   * @returns {string | null} the words to give with it, or null
   */
  function onPrompt() {
    if (!named || typed || own) check();
    if (launchMessageDue) {
      launchMessageDue = false;
      // Antigravity asked only from its second message didn't name its tab in real runs (card 1187),
      // so its launch message carries the no-name reminder. The line about an existing name waits.
      if (agent !== "antigravity" || own) return null;
    }
    if (own) return keepUpText(command, own, runNote);
    if (named !== false || given >= MAX_NAME_REMINDERS) return null;
    given += 1;
    return reminderText(command, runNote);
  }

  return { check, save, onPrompt };
}

function failureWords(r) {
  if (r.json?.error === "empty-name") return 'Give the tab a name, e.g. name "Empty cart fix".';
  const why =
    r.status === 0 ? "the site couldn't be reached"
    : r.status === 409 ? "this session has ended"
    : r.status === 401 ? "this session isn't signed in to the site any more"
    : `the site answered with an error (${r.status})`;
  return `The name wasn't saved: ${why}. Carry on with your work.`;
}
