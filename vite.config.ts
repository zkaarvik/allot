import { basename } from "node:path";
import { cloudflare } from "@cloudflare/vite-plugin";
import tailwindcss from "@tailwindcss/vite";
import { tanstackRouter } from "@tanstack/router-plugin/vite";
import react from "@vitejs/plugin-react";
import { defineConfig, type UserConfig } from "vite";
import { VitePWA } from "vite-plugin-pwa";
import { DEV_KEY_FILE, publicKeyOf } from "./scripts/backupKey.ts";
import { HEADERS_FILE } from "./scripts/securityHeaders.ts";

export default defineConfig(async ({ mode }): Promise<UserConfig> => {
  // Read by cloudflare.config.ts. A deployed Worker has its own key, as a secret.
  if (mode === "development" || mode === "test")
    process.env.ALLOT_DEV_BACKUP_PUBLIC_KEY = await publicKeyOf(DEV_KEY_FILE);
  return {
    // A dev server on another state folder keeps its own dependency cache, so it can't reload the first.
    ...(process.env.ALLOT_STATE ? { cacheDir: `node_modules/.vite-${basename(process.env.ALLOT_STATE)}` } : {}),
    // The end-to-end tests' log has only the browser's errors: a warning repeats on every render (e2e/fixtures.ts).
    ...(mode === "test"
      ? { server: { forwardConsole: { unhandledErrors: true, logLevels: ["error" as const] } } }
      : {}),
    define: { __BUILD_ID__: JSON.stringify(Date.now().toString(36)) },
    plugins: [
      tanstackRouter({
        target: "react",
        autoCodeSplitting: true,
        routesDirectory: "src/client/routes",
        generatedRouteTree: "src/client/routeTree.gen.ts",
      }),
      react(),
      tailwindcss(),
      // The installable app and its service worker (technical design §14). Builds only: the dev server has none.
      VitePWA({
        // A new version waits for someone to reload (src/client/lib/appUpdate.ts).
        registerType: "prompt",
        injectRegister: false,
        // Cloudflare Access refuses a request without its cookie, and browsers leave cookies off the manifest's.
        useCredentials: true,
        includeAssets: ["icon.svg", "apple-touch-icon.png"],
        manifest: {
          id: "/",
          name: "Allot",
          short_name: "Allot",
          description: "Give every dollar a job.",
          lang: "en-CA",
          start_url: "/",
          scope: "/",
          display: "standalone",
          background_color: "#eff1f1",
          theme_color: "#eff1f1",
          icons: [
            { src: "/icon-192.png", sizes: "192x192", type: "image/png" },
            { src: "/icon-512.png", sizes: "512x512", type: "image/png" },
            { src: "/icon-maskable-512.png", sizes: "512x512", type: "image/png", purpose: "maskable" },
          ],
        },
        workbox: {
          globPatterns: ["**/*.{js,css,html,woff2}"],
          // The API and Cloudflare Access's own pages always go to the network.
          navigateFallbackDenylist: [/^\/api\//, /^\/cdn-cgi\//],
          cleanupOutdatedCaches: true,
        },
      }),
      // Builds only: the dev server puts scripts of its own in the page, which the policy would stop.
      {
        name: "allot-security-headers",
        apply: "build",
        applyToEnvironment: (environment) => environment.name === "client",
        generateBundle() {
          this.emitFile({ type: "asset", fileName: "_headers", source: HEADERS_FILE });
        },
      },
      // Runs the API Worker in workerd (the Workers runtime) inside the Vite dev server, with a local D1.
      // ALLOT_STATE points it at another state folder, e.g. a copy of .cloudflare/state for an acceptance
      // check that shouldn't touch the everyday dev data.
      cloudflare({
        ...(process.env.ALLOT_STATE ? { persistState: { path: process.env.ALLOT_STATE } } : {}),
        // The end-to-end tests' servers start together, and would all take the same port for a debugger.
        ...(process.env.ALLOT_E2E ? { inspectorPort: false as const } : {}),
      }),
    ],
  };
});
