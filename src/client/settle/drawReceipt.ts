/**
 * Draws a settlement's receipt on a canvas, to copy or save as an image. It's paper, so it's always in the
 * light theme's colours (styles.css), whatever theme it's made in.
 */
import type { Receipt, ReceiptLine } from "./receipt";

const INK = "#1f2a2e";
const SLATE = "#4e595d";
const MIST = "#eff1f1";
const PAPER = "#ffffff";
const RULE = "#e0e4e4";
const EDGE = "#b3bcbe";
const MARIGOLD = "#e8a33d";

const DISPLAY = '"Gabarito Variable", system-ui, sans-serif';
const SANS = '"Figtree Variable", system-ui, sans-serif';

const TOOTH = 12;
const MARGIN = 20;
const PAPER_WIDTH = TOOTH * 30;
export const RECEIPT_WIDTH = PAPER_WIDTH + MARGIN * 2;
const PAD = 24;
/** Pixels in the image for each on the page, so it's sharp on any screen it's sent to. */
const SCALE = 3;

/** Lays the receipt out from the top, drawing it when `draw` is set. Returns the height of the image. */
function paint(ctx: CanvasRenderingContext2D, r: Receipt, draw: boolean): number {
  const left = MARGIN + PAD;
  const right = MARGIN + PAPER_WIDTH - PAD;
  const inner = right - left;
  let y = MARGIN + PAD;
  ctx.textBaseline = "alphabetic";

  const font = (size: number, weight: number, family = SANS) => (ctx.font = `${weight} ${size}px ${family}`);
  const text = (words: string, x: number, baseline: number, color: string, align: "left" | "right" = "left") => {
    if (!draw) return;
    ctx.fillStyle = color;
    ctx.textAlign = align;
    ctx.fillText(words, x, baseline);
  };
  const fit = (words: string, room: number) => {
    if (ctx.measureText(words).width <= room) return words;
    // Whole letters as people see them, so an emoji made of several characters isn't cut in half.
    const letters = Array.from(new Intl.Segmenter().segment(words), (s) => s.segment);
    while (letters.length > 0 && ctx.measureText(`${letters.join("")}…`).width > room) letters.pop();
    return `${letters.join("").trimEnd()}…`;
  };
  /** Broken at spaces into rows that fit; a word too long for a row is cut. */
  const wrap = (words: string, room: number) => {
    const rows: string[] = [];
    for (const word of words.split(/\s+/)) {
      const longer = rows.length > 0 ? `${rows[rows.length - 1]} ${word}` : word;
      if (rows.length > 0 && ctx.measureText(longer).width <= room) rows[rows.length - 1] = longer;
      else rows.push(word);
    }
    return rows.map((row) => fit(row, room));
  };
  const rule = (color: string) => {
    if (!draw) return;
    ctx.fillStyle = color;
    ctx.fillRect(left, y, inner, 1);
  };

  // The logo, as in Logo.tsx, with the wordmark.
  if (draw) {
    ctx.save();
    ctx.translate(left, y - 4);
    ctx.scale(24 / 34, 24 / 34);
    ctx.fillStyle = INK;
    ctx.beginPath();
    ctx.roundRect(2, 20, 30, 10, 5);
    ctx.fill();
    ctx.beginPath();
    ctx.arc(17, 15, 9, 0, Math.PI * 2);
    ctx.fillStyle = MARIGOLD;
    ctx.fill();
    ctx.strokeStyle = INK;
    ctx.lineWidth = 2.5;
    ctx.stroke();
    ctx.restore();
  }
  font(18, 800, DISPLAY);
  text("allot", left + 32, y + 14, INK);
  y += 20 + 24;

  font(13, 600);
  text(fit(r.tabName, inner), left, y + 10, SLATE);
  y += 18;
  font(13, 400);
  text(r.settledOn, left, y + 10, SLATE);
  y += 18;
  if (r.spending) {
    text(fit(r.spending, inner), left, y + 10, SLATE);
    y += 18;
  }
  y += 14;

  font(22, 700, DISPLAY);
  for (const row of wrap(r.headline, inner)) {
    text(row, left, y + 18, INK);
    y += 26;
  }
  if (r.amount) {
    font(46, 800, DISPLAY);
    text(r.amount, left, y + 40, INK);
    y += 52;
  }
  y += 14;

  font(12, 400);
  const owes = fit(r.owes, inner);
  text(owes, right, y + 10, SLATE, "right");
  y += 18;

  const line = (l: ReceiptLine, color: string) => {
    rule(color);
    y += 10;
    font(15, 600);
    text(l.amount, right, y + 13, INK, "right");
    text(fit(l.label, inner - ctx.measureText(l.amount).width - 16), left, y + 13, INK);
    y += 20;
    font(13, 400);
    for (const row of l.details.flatMap((d) => wrap(d, inner))) {
      text(row, left, y + 11, SLATE);
      y += 18;
    }
    y += 8;
  };
  for (const l of r.lines) line(l, RULE);
  if (r.total) line(r.total, EDGE);

  return Math.ceil(y + PAD - 8 + TOOTH / 2 + MARGIN);
}

/** The paper: straight at the top and sides, torn off along the bottom. */
function paper(ctx: CanvasRenderingContext2D, height: number) {
  const bottom = height - MARGIN;
  ctx.beginPath();
  ctx.moveTo(MARGIN, MARGIN);
  ctx.lineTo(MARGIN + PAPER_WIDTH, MARGIN);
  ctx.lineTo(MARGIN + PAPER_WIDTH, bottom - TOOTH / 2);
  for (let x = MARGIN + PAPER_WIDTH; x > MARGIN; x -= TOOTH) {
    ctx.lineTo(x - TOOTH / 2, bottom);
    ctx.lineTo(x - TOOTH, bottom - TOOTH / 2);
  }
  ctx.closePath();
  ctx.fillStyle = PAPER;
  ctx.fill();
}

/** Draws the receipt on the canvas, which takes its size, and gives it as a PNG. */
export async function drawReceipt(canvas: HTMLCanvasElement, r: Receipt): Promise<Blob> {
  // A canvas doesn't wait for fonts. One that can't load leaves the system's in its place.
  const letters = JSON.stringify(r);
  await Promise.allSettled(
    [`800 46px ${DISPLAY}`, `400 13px ${SANS}`].map((font) => document.fonts.load(font, letters)),
  );
  const ctx = canvas.getContext("2d");
  if (!ctx) throw new Error("This browser can't draw the image.");
  const height = paint(ctx, r, false);
  canvas.width = RECEIPT_WIDTH * SCALE;
  canvas.height = height * SCALE;
  ctx.scale(SCALE, SCALE);
  ctx.fillStyle = MIST;
  ctx.fillRect(0, 0, RECEIPT_WIDTH, height);
  paper(ctx, height);
  paint(ctx, r, true);
  return new Promise((resolve, reject) =>
    canvas.toBlob(
      (blob) => (blob ? resolve(blob) : reject(new Error("This browser can't make the image."))),
      "image/png",
    ),
  );
}
