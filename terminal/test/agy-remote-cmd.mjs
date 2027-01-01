// Stand-in for Antigravity in the Remote Control test (card 1187): it draws the
// input box, writes the conversation file that names the session folder (which is
// how the bridge learns the task has begun), and turns Remote Control "on" when
// `/remote-control` and Enter are typed into it. Like 1.6.7, it loses its
// starting task when `--remote-control` is on the command line with it.
// VC_AGY_SLOW_BOX draws the command box late, leaving time to press a key while
// it is going in; keys that arrive after its Enter are printed as AFTER=.
import fs from "node:fs";
import os from "node:os";
import path from "node:path";

const argv = process.argv.slice(2);
if (argv.length === 1 && (argv[0] === "--help" || argv[0] === "models")) {
  const help = "  --mode\n  --model\n  --remote-control\n";
  await new Promise((done) => process.stdout.write(argv[0] === "--help" ? help : "", done));
  process.exit(0);
}
process.stdin.setRawMode(true);

const LINE = "─".repeat(40);
const box = (row, x) => `\x1b[2J\x1b[5;1H${LINE}\x1b[6;1H> ${row}\x1b[7;1H${LINE}\x1b[6;${x + 1}H`;
const dropped = argv.includes("-i") && argv.includes("--remote-control");
process.stdout.write(`ARGV_BEGIN${JSON.stringify(argv)}ARGV_END\n`);
process.stdout.write(box("\x1b[36mAuto mode\x1b[39m", 2));

if (argv.includes("-i") && !dropped) {
  const session = argv[argv.indexOf("--add-dir") + 1];
  setTimeout(() => {
    const dir = path.join(os.homedir(), ".gemini", "antigravity-cli", "conversations");
    fs.mkdirSync(dir, { recursive: true });
    fs.writeFileSync(path.join(dir, "11111111-2222-3333-4444-555555555555.db"), `task in ${path.basename(session)}`);
  }, 200);
}

let typed = "";
let times = 0;
const PASTE = "\x1b[200~/remote-control\x1b[201~";
const slow = Boolean(process.env.VC_AGY_SLOW_BOX);
process.stdin.on("data", (d) => {
  typed += d.toString("utf8");
  if (typed === PASTE) {
    const show = () => process.stdout.write(box("\x1b[94m/remote-control\x1b[39m", 17));
    if (!slow) return show();
    process.stdout.write("\x1b[2;1HPASTE_SEEN\x1b[6;3H");
    setTimeout(show, 800);
  } else if (typed.startsWith(`${PASTE}\r`)) {
    times += 1;
    typed = typed.slice(PASTE.length + 1);
    process.stdout.write(`${box("", 2)}\x1b[3;1H  ⎿  Remote control on for this session.\x1b[6;3HTYPED_TIMES=${times};\x1b[6;3H`);
    if (typed) process.stdout.write(`AFTER=${typed};`);
  } else if (times) {
    process.stdout.write(`AFTER=${typed};`);
  }
});
