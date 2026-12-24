/**
 * Takes a picture of a screen in the made-up budget, with `npm run dev:sample` running:
 *
 *   npm run screenshot -- "/plans/:sam" before.png --phone --to "Add a group"
 *
 * - `:sam` and `:riley` in the address are their plans. It signs in as Sam, or as Riley with `--riley`.
 * - `--phone` is a phone's size and touches, and `--dark` the dark colours.
 * - `--click <text>` clicks what has exactly that name or text, and can be given more than once.
 * - `--to <text>` scrolls to that text, and `--full` takes the whole page.
 */
import { parseArgs } from "node:util";
import { chromium, devices } from "playwright";

const { values, positionals } = parseArgs({
  allowPositionals: true,
  options: {
    phone: { type: "boolean" },
    dark: { type: "boolean" },
    riley: { type: "boolean" },
    full: { type: "boolean" },
    click: { type: "string", multiple: true, default: [] },
    to: { type: "string" },
  },
});
const [path, file] = positionals;
if (!path?.startsWith("/") || !file)
  throw new Error('Say which screen, and the file to make: npm run screenshot -- "/plans/:sam" before.png');

const origin = "http://localhost:5190";
// The made-up household's IDs (src/worker/devSeed.ts).
const plans = { ":sam": "01JDEVPLANSAM0000000000000", ":riley": "01JDEVPLANRILEY00000000000" };
const userId = values.riley ? "01JDEVUSERRILEY00000000000" : "01JDEVUSERSAM0000000000000";

// Claude's cloud machines say where Chrome is. Elsewhere it's the installed one, as for the tests.
const chrome = process.env["CHROME_PATH"];
const browser = await chromium.launch(chrome ? { executablePath: chrome } : { channel: "chrome" });
try {
  const context = await browser.newContext({
    ...(values.phone ? devices["Pixel 7"] : { viewport: { width: 1280, height: 900 } }),
    baseURL: origin,
    locale: "en-CA",
    colorScheme: values.dark ? "dark" : "light",
    reducedMotion: "reduce",
  });
  const signedIn = await context.request.post("/api/dev/sign-in", { headers: { Origin: origin }, data: { userId } });
  if (!signedIn.ok()) throw new Error(`Signing in failed: ${signedIn.status()}. Is npm run dev:sample ready?`);

  const page = await context.newPage();
  await page.goto(path.replace(/:sam|:riley/g, (name) => plans[name as keyof typeof plans]));
  await page.waitForLoadState("networkidle");
  for (const text of values.click) {
    const named = page.getByRole("button", { name: text, exact: true });
    await named
      .or(page.getByRole("link", { name: text, exact: true }))
      .or(page.getByText(text, { exact: true }))
      .first()
      .click();
    // The page is already idle just after a click, so give the next screen time to start loading.
    await page.waitForTimeout(500);
    await page.waitForLoadState("networkidle");
  }
  if (values.to) await page.getByText(values.to).first().scrollIntoViewIfNeeded();
  await page.screenshot({ path: file, fullPage: values.full ?? false });
  console.log(`${file}: ${page.url()}`);
} finally {
  await browser.close();
}
