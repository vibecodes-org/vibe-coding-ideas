// A cheap, NON-interactive command for the bridge to run in its PTY during the
// PROMPT tests (stand-in for `claude "<prompt>"`). It prints its argv (exactly
// what the PTY spawn handed it) between fixed markers as JSON — so a test can
// prove the URL-carried prompt arrived as ONE argv element, verbatim, with no
// shell splitting — then echoes stdin like sentinel-cmd.mjs.
// The bridge asks Codex and Antigravity what they can do before giving them an
// option (card 1187). VC_FAKE_HELP / VC_FAKE_MODELS stand in for an older one.
const asked = process.argv.slice(2);
if (asked.length === 1 && (asked[0] === "--help" || asked[0] === "models")) {
  const help = "  --mode  Set the mode (accept-edits, auto, plan)\n  --model\n  --remote <ADDR>\n  --remote-control\n  --approve-for-me\n  --no-alt-screen\n";
  const models = "gemini-4-neon-high\tGemini Neon (High)\ngemini-helium-medium\tGemini Helium (Medium)\n";
  const answer = asked[0] === "--help" ? (process.env.VC_FAKE_HELP ?? help) : (process.env.VC_FAKE_MODELS ?? models);
  await new Promise((done) => process.stdout.write(answer, done));
  process.exit(0);
}
process.stdout.write(`ARGV_BEGIN${JSON.stringify(process.argv.slice(2))}ARGV_END\n`);
process.stdout.write("READY\n");
process.stdin.on("data", (d) => process.stdout.write(d));
process.stdin.resume();
