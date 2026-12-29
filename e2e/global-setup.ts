import { test as setup } from "@playwright/test";
import path from "path";
import { createClient } from "@supabase/supabase-js";
import { buildAuthCookies } from "./fixtures/auth-cookies";
import { ensureTestUsers } from "./fixtures/supabase-admin";

const AUTH_DIR = path.join(__dirname, ".auth");

const SUPABASE_URL = process.env.NEXT_PUBLIC_SUPABASE_URL!;
const SUPABASE_SERVICE_ROLE_KEY = process.env.SUPABASE_SERVICE_ROLE_KEY!;

// Guard: in CI the tests must run on the throwaway local Supabase stack, never on
// a hosted project (card 1112). Stops a future edit sending CI back to production.
if (process.env.CI) {
  const host = new URL(SUPABASE_URL).hostname;
  if (host !== "127.0.0.1" && host !== "localhost") {
    throw new Error(
      `Refusing to run e2e in CI against ${host}: CI must use the local Supabase stack (127.0.0.1 or localhost).`,
    );
  }
}

const userConfigs = [
  { key: "userA", file: "user-a.json" },
  { key: "userB", file: "user-b.json" },
  { key: "admin", file: "admin.json" },
  { key: "fresh", file: "fresh.json" },
];

setup.setTimeout(60_000); // 1 minute — API auth is fast, no browser login needed

setup("create test users and authenticate", async ({ browser }) => {
  console.log(`[E2E Setup] SUPABASE_URL: ${SUPABASE_URL}`);

  // Ensure test users exist in Supabase
  console.log("[E2E Setup] Creating test users...");
  const testUsers = await ensureTestUsers();
  console.log("[E2E Setup] Test users ready");

  // Authenticate each user via API (bypasses CAPTCHA) and save storage state
  for (const config of userConfigs) {
    // Use the exact credentials ensureTestUsers() created (the TEST_* env vars are optional now
    // that CI runs on a fresh local database; the old fallback email here differed from the fixture's).
    const { email, password } = testUsers[config.key];

    console.log(`[E2E Setup] Authenticating ${config.key} via API...`);

    // Sign in via service-role client — bypasses CAPTCHA verification
    const supabase = createClient(SUPABASE_URL, SUPABASE_SERVICE_ROLE_KEY);
    const { data, error } = await supabase.auth.signInWithPassword({ email, password });

    if (error || !data.session) {
      throw new Error(`API login failed for ${config.key}: ${error?.message ?? "no session returned"}`);
    }

    console.log(`[E2E Setup] ${config.key} authenticated successfully`);

    // Create a browser context, inject auth cookies, and save storage state
    const context = await browser.newContext();
    const cookies = buildAuthCookies(data.session);
    await context.addCookies(cookies);

    // Verify the cookies work by navigating to dashboard
    const page = await context.newPage();
    await page.goto("/dashboard");
    try {
      await page.waitForURL(/\/dashboard/, { timeout: 15_000 });
      console.log(`[E2E Setup] ${config.key} dashboard verified`);
    } catch {
      console.warn(`[E2E Setup] ${config.key} dashboard navigation timed out at: ${page.url()}`);
      // Take a screenshot so we can see what the user sees
      await page.screenshot({ path: path.join(AUTH_DIR, `${config.key}-debug.png`) });
      console.log(`[E2E Setup] ${config.key} debug screenshot saved`);
    }

    // Save auth state
    await context.storageState({ path: path.join(AUTH_DIR, config.file) });
    await context.close();
  }

  console.log("[E2E Setup] All users authenticated and storage states saved");
});
