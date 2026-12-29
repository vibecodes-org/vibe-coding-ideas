// A session names its own tab (card e90cd22f). The agent runs `vibecodes-msg name "<words>"`; the
// mailbox hands the words here, and this posts them to the site with the session's own token. It also
// decides, from memory, whether a prompt should carry a reminder that the tab still has no name.
// The site keeps the name apart from one the person typed, which always wins.
//
// The name is never logged, and never passed to the page by this route: the page is only told that a
// name was saved and reads it from its own session list.

/** After this many reminders the tab simply keeps its start time. */
export const MAX_NAME_REMINDERS = 10;

/** @param {string} command how the agent should type the naming command */
function reminderText(command) {
  return (
    "[VibeCodes] This terminal tab has no name yet. Once you know what the person wants from this session (if it is a card, once you have read it), " +
    `run: \`${command} name "<2 or 3 plain words, 20 characters at most, saying what it is about>"\`. ` +
    "Do it alongside your first real action, don't mention it, and never put passwords, keys or personal details in the name. " +
    "If this message doesn't say what the session is about yet (a greeting, a status question, a one-word answer), skip it: you will be reminded. " +
    "If the session later moves on to different work, run it again with the new name."
  );
}

/**
 * @param {{
 *   post: (body: { name?: string }) => Promise<{ ok: boolean, status: number, json: any }>,
 *   command: string, launchedWithPrompt?: boolean, onNamed?: () => void, log?: Function,
 * }} deps  launchedWithPrompt: the agent was started with a message, so its first prompt is ours, not the person's.
 */
export function createSessionNamer({ post, command, launchedWithPrompt = false, onNamed = () => {}, log = () => {} }) {
  /** @type {boolean | null} null = the site hasn't told us yet */
  let named = null;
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

  /** Ask the site whether this session has any name yet. Changes nothing there. */
  async function check() {
    if (checking) return;
    checking = true;
    const r = await call({});
    checking = false;
    // A name saved while this was on its way is newer than its answer.
    if (r.ok && typeof r.json?.named === "boolean" && named !== true) named = r.json.named;
    log("info", "session name checked", { status: r.status, named });
  }

  /** @param {string} name @returns {Promise<{ status: "ok" | "error", body: string }>} */
  async function save(name) {
    const r = await call({ name });
    log("info", "session name save", { status: r.status });
    if (!r.ok) return { status: "error", body: failureWords(r) };
    named = true;
    try { onNamed(); } catch { /* the page finds the name at its next list refresh */ }
    return { status: "ok", body: r.json?.typed === true ? "Saved, but the tab keeps the name the person typed." : "Named." };
  }

  /**
   * A prompt was submitted. Answers at once, never waiting for the site.
   * @returns {string | null} the reminder to give with it, or null
   */
  function onPrompt() {
    if (named === null) check();
    if (launchMessageDue) {
      launchMessageDue = false;
      return null;
    }
    if (named !== false || given >= MAX_NAME_REMINDERS) return null;
    given += 1;
    return reminderText(command);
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
