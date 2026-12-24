// Fails when the built Worker is close to the free plan's 3 MB compressed limit (technical design §18).
// Run after `npm run build`.
import { readdirSync, readFileSync, statSync } from "node:fs";
import { join } from "node:path";
import { gzipSync } from "node:zlib";

const BUNDLE_DIR = ".cloudflare/output/v1/workers/default/bundle";
const LIMIT_BYTES = 2.5 * 1024 * 1024;

function files(dir: string): string[] {
  return readdirSync(dir).flatMap((name) => {
    const path = join(dir, name);
    return statSync(path).isDirectory() ? files(path) : name.endsWith(".map") ? [] : [path];
  });
}

let total: number;
try {
  total = files(BUNDLE_DIR).reduce((sum, path) => sum + gzipSync(readFileSync(path)).length, 0);
} catch {
  console.error(`No Worker bundle in ${BUNDLE_DIR}. Run \`npm run build\` first.`);
  process.exit(1);
}

const mb = (bytes: number) => `${(bytes / 1024 / 1024).toFixed(2)} MB`;
console.log(`Worker size: ${mb(total)} compressed (limit for this check: ${mb(LIMIT_BYTES)}).`);
if (total > LIMIT_BYTES) {
  console.error("The Worker is too close to the free plan's 3 MB limit.");
  process.exit(1);
}
