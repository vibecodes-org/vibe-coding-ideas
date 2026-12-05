// Run: cd terminal/bridge && node --test
import { test } from "node:test";
import assert from "node:assert/strict";
import {
  antigravityConnectorArgs,
  antigravityConnectorDiffers,
  antigravityConnectorPlan,
  antigravityMcpUrl,
} from "./antigravity-connector.js";

const URL_LIVE = "https://vibecodes.co.uk/api/mcp";
const withEntry = (url) => JSON.stringify({ mcpServers: { vibecodes: { disabled: false, serverUrl: url } } });

test("no config file: add the connector", () => {
  assert.equal(antigravityConnectorPlan(null, URL_LIVE), "add");
  assert.equal(antigravityConnectorPlan(undefined, URL_LIVE), "add");
  assert.equal(antigravityConnectorPlan("", URL_LIVE), "add");
});

test("config without a vibecodes entry: add it", () => {
  assert.equal(antigravityConnectorPlan(JSON.stringify({ mcpServers: { other: { serverUrl: "x" } } }), URL_LIVE), "add");
  assert.equal(antigravityConnectorPlan("{}", URL_LIVE), "add");
  assert.equal(antigravityConnectorPlan("[]", URL_LIVE), "add");
});

test("vibecodes already present: leave alone", () => {
  assert.equal(antigravityConnectorPlan(withEntry(URL_LIVE), URL_LIVE), "ok");
});

test("vibecodes present with another address: never overwritten, and flagged", () => {
  const text = withEntry("https://vibecodes.co.uk/api/mcp-old");
  assert.equal(antigravityConnectorPlan(text, "http://localhost:3000/api/mcp"), "ok");
  assert.equal(antigravityConnectorDiffers(text, "http://localhost:3000/api/mcp"), true);
  assert.equal(antigravityConnectorDiffers(withEntry(URL_LIVE), URL_LIVE), false);
  assert.equal(antigravityConnectorDiffers(null, URL_LIVE), false);
});

test("malformed JSON: add, never throw", () => {
  assert.equal(antigravityConnectorPlan("{ not json", URL_LIVE), "add");
  assert.equal(antigravityConnectorDiffers("{ not json", URL_LIVE), false);
});

test("argv: flags before the name, address from the app address without a trailing slash", () => {
  assert.equal(antigravityMcpUrl("https://vibecodes.co.uk/"), URL_LIVE);
  assert.equal(antigravityMcpUrl("http://localhost:3000"), "http://localhost:3000/api/mcp");
  assert.deepEqual(antigravityConnectorArgs(URL_LIVE), ["mcp", "add", "--type", "http", "vibecodes", URL_LIVE]);
});
