import { defineConfig, globalIgnores } from "eslint/config";
import nextVitals from "eslint-config-next/core-web-vitals";
import nextTs from "eslint-config-next/typescript";

const eslintConfig = defineConfig([
  ...nextVitals,
  ...nextTs,
  // Override default ignores of eslint-config-next.
  globalIgnores([
    // Default ignores of eslint-config-next:
    ".next/**",
    "out/**",
    "build/**",
    "next-env.d.ts",
    // Built by scripts/build-board-view.mjs (one 500 KB line).
    "mcp-server/src/apps/board-view/board-view-html.generated.ts",
    // Claude Code native-worktree copies of this repo (`claude --worktree`,
    // fired by the in-app terminal for a second concurrent session) — each
    // is a full checkout; linting them re-reports every finding N+1 times.
    ".claude/**",
  ]),
  // Project rule overrides. Warnings (not errors) for the intentional patterns
  // below so the blocking lint gate stays clean without risky refactors.
  {
    files: ["**/*.ts", "**/*.tsx"],
    rules: {
      "@typescript-eslint/no-unused-vars": [
        "warn",
        {
          argsIgnorePattern: "^_",
          varsIgnorePattern: "^_",
          caughtErrorsIgnorePattern: "^_",
        },
      ],
      "react-hooks/set-state-in-effect": "error",
      "react-hooks/purity": "error",
    },
  },
  // Playwright's `use()` fixture API trips the rules-of-hooks heuristic.
  {
    files: ["e2e/**"],
    rules: {
      "react-hooks/rules-of-hooks": "off",
    },
  },
  // The in-app terminal helper (Electron main) and bridge are CommonJS by
  // nature — `require()` is the correct module system there, not a violation.
  {
    files: ["terminal/**/*.js", "terminal/**/*.cjs"],
    rules: {
      "@typescript-eslint/no-require-imports": "off",
    },
  },
]);

export default eslintConfig;
