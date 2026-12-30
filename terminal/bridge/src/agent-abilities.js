// Can this Mac's copy of Codex or Antigravity do what was asked (card 1187)? An
// option the program doesn't know stops it at start, so each one is checked
// first: the flag must be in the program's own `--help`, and an Antigravity
// model and level must be in `agy models`. Anything missing or unreadable is
// left out and reported in `dropped`, so the terminal can say so.
//
// Claude is never checked: its command is unchanged.

const HELP_TIMEOUT_MS = 3000;
const MODELS_TIMEOUT_MS = 8000; // `agy models` asks its server: about 2.6 s

const flag = (name) => new RegExp(`(^|\\s)${name}(\\s|=|,|$)`, "m");
const AUTO_HELP = {
  codex: flag("--approve-for-me"),
  // `--mode    Set the agent execution mode for this session (accept-edits, auto, plan)`
  antigravity: /^\s*--mode\s[^\n]*\bauto\b/m,
};
const REMOTE_HELP = { codex: flag("--remote"), antigravity: flag("--remote-control") };
const CODEX_INLINE_HELP = flag("--no-alt-screen");

/**
 * Run the program for `checkAgentOptions`. `agy --help` prints to stderr, so
 * both streams are read. Null when it couldn't be run or didn't finish in time.
 * @param {{ execFile: Function, target: (args: string[]) => { file: string, args: string[] | string }, env: object }} how
 * @returns {(args: string[], timeoutMs: number) => Promise<string | null>}
 */
export function programRunner({ execFile, target, env }) {
  return (args, timeoutMs) =>
    new Promise((resolve) => {
      const t = target(args);
      const verbatim = typeof t.args === "string";
      const child = execFile(
        t.file,
        verbatim ? [t.args] : t.args,
        { env, timeout: timeoutMs, maxBuffer: 1024 * 1024, windowsHide: true, windowsVerbatimArguments: verbatim },
        (err, stdout, stderr) => {
          const text = `${stdout ?? ""}\n${stderr ?? ""}`;
          resolve(err && (err.killed || typeof err.code === "string") ? null : text);
        },
      );
      child?.stdin?.end();
    });
}

/** Whether `agy models` offers this model at this level (an Orchestrator has none). */
export function antigravityModelOffered(listing, model, effort) {
  const wanted = effort ? `${model}-${effort}` : model;
  return String(listing ?? "")
    .split("\n")
    .some((line) => line.split("\t")[0].trim() === wanted);
}

/**
 * @param {{ agent: string, auto?: boolean, remoteControl?: boolean, model?: string | null, effort?: string | null,
 *   run: (args: string[], timeoutMs: number) => Promise<string | null> }} p
 *   `run` answers what the program printed, or null when it couldn't be run.
 * @returns {Promise<{ auto: boolean, remoteControl: boolean, model: boolean, dropped: ("auto" | "remote-control" | "model")[], inline?: boolean }>}
 *   `inline`: this Codex can start without its full screen, so a note above it stays visible.
 */
export async function checkAgentOptions({ agent, auto = false, remoteControl = false, model = null, effort = null, run }) {
  const checked = agent === "codex" || agent === "antigravity";
  if (!checked) return { auto, remoteControl, model: !!model, dropped: [] };
  const ask = (args, ms) => Promise.resolve(run(args, ms)).catch(() => null);
  const needsModels = agent === "antigravity" && !!model;
  const [help, listing] = await Promise.all([
    auto || remoteControl ? ask(["--help"], HELP_TIMEOUT_MS) : null,
    needsModels ? ask(["models"], MODELS_TIMEOUT_MS) : null,
  ]);
  const result = {
    auto: auto && AUTO_HELP[agent].test(help ?? ""),
    remoteControl: remoteControl && REMOTE_HELP[agent].test(help ?? ""),
    model: !!model && (!needsModels || antigravityModelOffered(listing, model, effort)),
    dropped: [],
  };
  if (auto && !result.auto) result.dropped.push("auto");
  if (remoteControl && !result.remoteControl) result.dropped.push("remote-control");
  if (model && !result.model) result.dropped.push("model");
  if (agent === "codex" && result.dropped.length > 0) result.inline = CODEX_INLINE_HELP.test(help ?? "");
  return result;
}
