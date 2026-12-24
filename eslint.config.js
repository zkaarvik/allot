import js from "@eslint/js";
import reactHooks from "eslint-plugin-react-hooks";
import globals from "globals";
import tseslint from "typescript-eslint";

export default tseslint.config(
  // Worktrees are checkouts of their own, linted from inside them.
  { ignores: [".claude/worktrees/", ".cloudflare/", ".tsbuild/", "dist/", "node_modules/", "src/client/routeTree.gen.ts"] },
  js.configs.recommended,
  ...tseslint.configs.recommended,
  {
    files: ["src/client/**/*.{ts,tsx}"],
    languageOptions: { globals: globals.browser },
    plugins: { "react-hooks": reactHooks },
    rules: reactHooks.configs.recommended.rules,
  },
  {
    files: ["*.{js,mjs,ts}", "scripts/**/*.{js,mjs,ts}", "e2e/**/*.{mjs,ts}"],
    languageOptions: { globals: globals.node },
  },
  // A promise nobody waits for hides its error: await it, catch it, or mark it with `void`. This needs types,
  // so an unchanged file is only checked again without the cache, as CI does.
  {
    files: ["**/*.{ts,tsx}"],
    languageOptions: { parserOptions: { projectService: true, tsconfigRootDir: import.meta.dirname } },
    rules: { "@typescript-eslint/no-floating-promises": "error" },
  },
  {
    rules: {
      "@typescript-eslint/no-unused-vars": ["error", { argsIgnorePattern: "^_", varsIgnorePattern: "^_" }],
      "@typescript-eslint/consistent-type-imports": "error",
    },
  },
);
