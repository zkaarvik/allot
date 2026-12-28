/** Where `server.ts` serves the app for the tests; its ports are there too. */
export const APP_URL = "http://localhost:5181";
export const ACCESS_URL = "http://localhost:5182";
export const BUILT_URL = "http://localhost:5185";

/** What `servers.ts` prints once they all answer, for Playwright to wait for. */
export const SERVERS_READY = "The servers are ready.";
