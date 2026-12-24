import js from "@eslint/js";
import reactHooks from "eslint-plugin-react-hooks";
import globals from "globals";
import tseslint from "typescript-eslint";

export default tseslint.config(
  // Worktrees are checkouts of their own, linted from inside them.
  { ignores: [".claude/worktrees/", ".cloudflare/", ".tsbuild/", "dist/", "node_modules/", "src/client/routeTree.gen.ts"] },
  js.configs.recommended,
  // Some rules need types, such as the one for promises nobody waits for. ESLint's cache would miss a change to
  // a type in another file, so lint runs without it.
  ...tseslint.configs.recommendedTypeChecked,
  { languageOptions: { parserOptions: { projectService: true, tsconfigRootDir: import.meta.dirname } } },
  {
    files: ["src/client/**/*.{ts,tsx}"],
    languageOptions: { globals: globals.browser },
    plugins: { "react-hooks": reactHooks },
    rules: reactHooks.configs.recommended.rules,
  },
  {
    files: ["*.{js,ts}", "scripts/**/*.ts", "e2e/**/*.ts"],
    languageOptions: { globals: globals.node },
  },
  {
    rules: {
      // The router's redirects and "not found" are thrown, though they aren't errors.
      "@typescript-eslint/only-throw-error": ["error", { allow: [{ from: "package", package: "@tanstack/router-core", name: ["Redirect", "NotFoundError"] }] }],
      // A function can be async only because its caller expects a promise.
      "@typescript-eslint/require-await": "off",
    },
  },
  {
    files: ["**/*.{ts,tsx}"],
    rules: {
      // In a `try`, a promise returned without `await` fails after the `catch` could have caught it.
      "@typescript-eslint/return-await": ["error", "error-handling-correctness-only"],
    },
  },
  // Vitest's own matchers, such as `expect.any`, are `any`.
  { files: ["**/*.test.{ts,tsx}"], rules: { "@typescript-eslint/no-unsafe-assignment": "off" } },
  // Only this file: everything else is TypeScript.
  { files: ["**/*.js"], ...tseslint.configs.disableTypeChecked },
  {
    rules: {
      "@typescript-eslint/no-unused-vars": ["error", { argsIgnorePattern: "^_", varsIgnorePattern: "^_" }],
      "@typescript-eslint/consistent-type-imports": "error",
    },
  },
);
