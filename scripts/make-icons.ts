// Draws the app icons into public/ from the logo: the coin dropping into the slot, marigold on ink
// (product plan §3). Run by hand after changing the drawing; needs Google Chrome, like the browser tests.
import { mkdirSync, writeFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { join } from "node:path";
import { chromium } from "playwright";

const INK = "#1f2a2e";
const CHALK = "#f7f8f4";
const MARIGOLD = "#e8a33d";
const out = fileURLToPath(new URL("../public", import.meta.url));

/** `scale` is the drawing's share of the icon; `corner` rounds the background (phones cut their own shape). */
const svg = ({
  scale,
  corner,
}: {
  scale: number;
  corner: number;
}) => `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 512 512">
  <rect width="512" height="512" rx="${corner}" fill="${INK}"/>
  <g transform="translate(256 256) scale(${(512 * scale) / 34}) translate(-17 -18)">
    <rect x="2" y="20" width="30" height="10" rx="5" fill="${CHALK}"/>
    <circle cx="17" cy="15" r="9" fill="${MARIGOLD}" stroke="${INK}" stroke-width="2.5"/>
  </g>
</svg>
`;

const any = svg({ scale: 0.74, corner: 116 });
const fullBleed = svg({ scale: 0.6, corner: 0 });

mkdirSync(out, { recursive: true });
writeFileSync(join(out, "icon.svg"), any);

const browser = await chromium.launch({ channel: "chrome" });
for (const [name, size, drawing] of [
  ["icon-192.png", 192, any],
  ["icon-512.png", 512, any],
  ["icon-maskable-512.png", 512, fullBleed],
  ["apple-touch-icon.png", 180, fullBleed],
] as const) {
  const page = await browser.newPage({ viewport: { width: size, height: size } });
  await page.setContent(`<style>body{margin:0}svg{display:block;width:${size}px;height:${size}px}</style>${drawing}`);
  await page.screenshot({ path: join(out, name), omitBackground: true });
  await page.close();
}
await browser.close();
