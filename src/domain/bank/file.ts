/**
 * Bank files (product plan §5.6): CSV with a column mapping, and OFX/QFX. They're read in the browser
 * and turned into `BankTxn` rows for one account, which the server applies like a bank page
 * (technical design §9.1). Everything here is pure, so the same code is tested in Node.
 */
import { z } from "zod";
import { type CurrencyCode, minorUnits } from "../money";
import { type BankTxn, withProviderTxnIds } from "./types";

/** Every row from a file is for the one account the person chose. */
export const FILE_ACCOUNT = "file";

export interface FileProblem {
  /** 1-based, as a spreadsheet numbers rows. */
  row: number;
  message: string;
}

export interface ParsedFile {
  transactions: (BankTxn & { providerTxnId: string })[];
  problems: FileProblem[];
  /** The balance the file states, in the currency's minor unit, for showing beside the account's. */
  balance?: { amount: number; date: string } | undefined;
}

/**
 * A bank file's text. Banks write UTF-8, UTF-16 (spreadsheet exports) or Windows-1252 (most OFX and QFX,
 * and older CSVs), and what a file says about itself is often wrong or missing. So the bytes decide: a
 * byte-order mark, then the zero bytes UTF-16 has in plain text, then UTF-8 if every byte fits it.
 */
export function decodeFile(bytes: Uint8Array): string {
  const decode = (encoding: string) => new TextDecoder(encoding).decode(bytes);
  if (bytes[0] === 0xff && bytes[1] === 0xfe) return decode("utf-16le");
  if (bytes[0] === 0xfe && bytes[1] === 0xff) return decode("utf-16be");
  if (bytes.length >= 2 && bytes[0] !== 0 && bytes[1] === 0) return decode("utf-16le");
  if (bytes.length >= 2 && bytes[0] === 0 && bytes[1] !== 0) return decode("utf-16be");
  try {
    return new TextDecoder("utf-8", { fatal: true, ignoreBOM: false }).decode(bytes);
  } catch {
    return decode("windows-1252");
  }
}

/**
 * A file's transactions in parts of about `size` to send one at a time, oldest first. A day is never split:
 * the second of two alike on one day would look like a repeat of the first once that was saved.
 */
export function fileParts<T extends { date: string }>(transactions: readonly T[], size: number): T[][] {
  const parts: T[][] = [];
  const days = new Map<string, T[]>();
  for (const t of transactions) days.set(t.date, [...(days.get(t.date) ?? []), t]);
  for (const [, day] of [...days].sort(([a], [b]) => (a < b ? -1 : 1))) {
    const last = parts.at(-1);
    if (last && last.length + day.length <= size) last.push(...day);
    // Only a single day larger than a part has to be split.
    else for (let i = 0; i < day.length; i += size) parts.push(day.slice(i, i + size));
  }
  return parts;
}

// ── Amounts and dates ─────────────────────────────────────────────────────────

/**
 * The currency's minor units (cents for CAD) from a bank's way of writing money: "1,234.56", "-$12.00",
 * "(12.00)", "12.00-", "12.00 DR", "$ 5", "¥1,200", "CAD 12.00", and as French writes it, "1 234,56 $".
 * A comma is a thousands separator unless one or two digits end the amount after it. Returns null for
 * anything else, for an empty cell, and for digits finer than the currency has ("1.5" yen).
 */
export function parseAmount(text: string, currency: CurrencyCode): number | null {
  let t = text.trim().replace(/\s+/g, "");
  if (!t) return null;
  let negative = false;
  if (/^\(.*\)$/.test(t)) {
    negative = true;
    t = t.slice(1, -1);
  }
  const suffix = /(DR|CR|-)$/i.exec(t);
  if (suffix) {
    if (suffix[1]!.toUpperCase() !== "CR") negative = !negative;
    t = t.slice(0, -suffix[1]!.length);
  }
  if (t.startsWith("-") || t.startsWith("−")) {
    negative = !negative;
    t = t.slice(1);
  } else if (t.startsWith("+")) t = t.slice(1);
  // Only the plan's own code in front, or a reference such as "REF1234" would be an amount.
  if (t.toUpperCase().startsWith(currency)) t = t.slice(currency.length);
  t = t.replace(/^[A-Z]{0,2}\p{Sc}/iu, "").replace(/(?:[A-Z]{3}|\p{Sc})$/iu, "");
  if (t.startsWith("-")) {
    negative = !negative;
    t = t.slice(1);
  }
  if (/^(\d{1,3}(\.\d{3})+|\d+),\d{1,2}$/.test(t)) t = t.replaceAll(".", "").replace(",", ".");
  if (!/^(\d{1,3}(,\d{3})+|\d+)(\.\d+)?$|^\.\d+$/.test(t)) return null;
  const [whole = "0", fraction = ""] = t.replace(/,/g, "").split(".");
  const digits = minorUnits(currency);
  if (fraction.length > digits && !/^0+$/.test(fraction.slice(digits))) return null;
  const cents = Number(whole || "0") * 10 ** digits + Number((fraction + "0".repeat(digits)).slice(0, digits) || "0");
  if (!Number.isSafeInteger(cents)) return null;
  return negative && cents !== 0 ? -cents : cents;
}

export const dateOrders = ["ymd", "mdy", "dmy"] as const;
export type DateOrder = (typeof dateOrders)[number];

const MONTHS = ["jan", "feb", "mar", "apr", "may", "jun", "jul", "aug", "sep", "oct", "nov", "dec"];

function isoDate(y: number, m: number, d: number): string | null {
  if (y < 100) y += 2000;
  if (y < 1900 || y > 2200 || m < 1 || m > 12 || d < 1) return null;
  const date = new Date(Date.UTC(y, m - 1, d));
  if (date.getUTCMonth() !== m - 1) return null;
  return `${y}-${String(m).padStart(2, "0")}-${String(d).padStart(2, "0")}`;
}

/**
 * A `YYYY-MM-DD` date from a bank's way of writing one. Numbers only ("12/15/2026", "2026-12-15",
 * "20261215") follow `order` unless the year comes first; dates with a month's name ("Dec 15, 2026",
 * "15-Dec-2026") need no order. A time after the date is ignored.
 */
export function parseDate(text: string, order: DateOrder): string | null {
  const t = text
    .trim()
    .toLowerCase()
    .replace(/[t\s]\d{1,2}:\d{2}.*$/, "")
    .replace(/,/g, " ")
    .trim();
  if (!t) return null;
  if (/^\d{8}$/.test(t)) return isoDate(Number(t.slice(0, 4)), Number(t.slice(4, 6)), Number(t.slice(6, 8)));

  const named =
    /^(?:(\d{1,2})[\s./-]*([a-z]{3})[a-z]*\.?[\s./-]*(\d{2,4})|([a-z]{3})[a-z]*\.?[\s./-]*(\d{1,2})[\s./-]+(\d{2,4})|(\d{4})[\s./-]*([a-z]{3})[a-z]*[\s./-]*(\d{1,2}))$/.exec(
      t,
    );
  if (named) {
    const [, d1, m1, y1, m2, d2, y2, y3, m3, d3] = named;
    const month = MONTHS.indexOf((m1 ?? m2 ?? m3)!) + 1;
    if (month === 0) return null;
    return isoDate(Number(y1 ?? y2 ?? y3), month, Number(d1 ?? d2 ?? d3));
  }

  const parts = t.split(/[./-]|\s+/).filter(Boolean);
  if (parts.length !== 3 || !parts.every((p) => /^\d+$/.test(p))) return null;
  const [a, b, c] = parts.map(Number) as [number, number, number];
  if (parts[0]!.length === 4) return isoDate(a, b, c);
  if (parts[2]!.length !== 4 && parts[2]!.length !== 2) return null;
  return order === "dmy" ? isoDate(c, b, a) : order === "mdy" ? isoDate(c, a, b) : null;
}

/**
 * The date order that reads every value, preferring month first (how TD, RBC and most Canadian banks
 * write dates) when both do. `ambiguous` says both orders read every value, so the person should check.
 */
export function guessDateOrder(values: readonly string[]): { order: DateOrder; ambiguous: boolean } {
  const filled = values.filter((v) => v.trim());
  const reads = (order: DateOrder) => filled.every((v) => parseDate(v, order) !== null);
  if (filled.every((v) => /^\s*\d{4}/.test(v) || /[a-z]{3}/i.test(v))) return { order: "ymd", ambiguous: false };
  const mdy = reads("mdy");
  const dmy = reads("dmy");
  if (mdy && dmy) {
    // Equal days and months everywhere ("01/01") read the same either way.
    const differ = filled.some((v) => parseDate(v, "mdy") !== parseDate(v, "dmy"));
    return { order: "mdy", ambiguous: differ };
  }
  return { order: dmy ? "dmy" : "mdy", ambiguous: false };
}

// ── CSV ───────────────────────────────────────────────────────────────────────

/** Rows of cells. Quotes, doubled quotes inside them and line breaks inside them are handled; the delimiter is a comma, semicolon or tab, whichever the first lines use most. */
export function parseCsv(text: string): string[][] {
  const body = text.replace(/^\uFEFF/, "");
  const sample = body.split(/\r?\n/).slice(0, 5).join("\n");
  const count = (ch: string) => sample.split(ch).length - 1;
  const delimiter = [",", ";", "\t"].sort((a, b) => count(b) - count(a))[0]!;

  const rows: string[][] = [];
  let row: string[] = [];
  let cell = "";
  let quoted = false;
  for (let i = 0; i < body.length; i++) {
    const ch = body[i]!;
    if (quoted) {
      if (ch === '"') {
        if (body[i + 1] === '"') {
          cell += '"';
          i++;
        } else quoted = false;
      } else cell += ch;
    } else if (ch === '"' && cell.trim() === "") {
      quoted = true;
      cell = "";
    } else if (ch === delimiter) {
      row.push(cell);
      cell = "";
    } else if (ch === "\n" || ch === "\r") {
      if (ch === "\r" && body[i + 1] === "\n") i++;
      row.push(cell);
      rows.push(row);
      row = [];
      cell = "";
    } else cell += ch;
  }
  if (cell !== "" || row.length > 0) {
    row.push(cell);
    rows.push(row);
  }
  return rows.map((r) => r.map((c) => c.trim())).filter((r) => r.some((c) => c !== ""));
}

/** Which columns hold what, remembered for each account (product plan §5.6). Columns count from 0. */
export const csvMappingSchema = z.object({
  hasHeader: z.boolean(),
  date: z.number().int().min(0).max(99),
  dateOrder: z.enum(dateOrders),
  /** One or two columns, joined with a space ("Description 1" and "Description 2"). */
  description: z.array(z.number().int().min(0).max(99)).min(1).max(2),
  amount: z.discriminatedUnion("kind", [
    /** One signed column. `flip` for files where spending is positive, as many credit cards write it. */
    z.object({ kind: z.literal("one"), column: z.number().int().min(0).max(99), flip: z.boolean() }),
    /** Money out and money in, each in its own column. */
    z.object({ kind: z.literal("two"), out: z.number().int().min(0).max(99), in: z.number().int().min(0).max(99) }),
  ]),
  /** What the first row called every column, for telling whether the next file is laid out the same. */
  names: z.array(z.string().max(100)).max(100).optional(),
});
export type CsvMapping = z.infer<typeof csvMappingSchema>;

/** Whether nothing in the row reads as a date or an amount, so it can only name the columns. */
export const looksLikeHeader = (row: readonly string[], currency: CurrencyCode) =>
  row.every((c) => parseAmount(c, currency) === null && parseDate(c, "mdy") === null && parseDate(c, "dmy") === null);

/**
 * A first guess at the mapping: the header's names if there is one ("Date", "Description", "Amount",
 * "Debit"/"Credit", "Withdrawals"/"Deposits"), otherwise the columns' contents, as in TD's files
 * (date, description, money out, money in, balance).
 */
export function guessMapping(rows: readonly string[][], currency: CurrencyCode): CsvMapping | null {
  if (rows.length === 0) return null;
  const hasHeader = looksLikeHeader(rows[0]!, currency);
  const header = hasHeader ? rows[0]!.map((h) => h.toLowerCase()) : [];
  const data = rows.slice(hasHeader ? 1 : 0, 51);
  if (data.length === 0) return null;
  const width = Math.max(...data.map((r) => r.length));
  const column = (i: number) => data.map((r) => r[i] ?? "");
  const named = (...words: string[]) => header.findIndex((h) => words.some((w) => h.includes(w)));

  // Most of a column, so a stray row (a total, a note) doesn't hide what the column is.
  const mostly = (values: string[], reads: (v: string) => boolean) => {
    const bad = values.length - values.filter(reads).length;
    return values.length > 0 && bad <= Math.max(1, Math.floor(values.length * 0.2)) && bad * 2 < values.length;
  };
  const isDates = (i: number) => {
    const values = column(i).filter(Boolean);
    const readable = values.filter((v) => parseDate(v, "mdy") ?? parseDate(v, "dmy"));
    const order = guessDateOrder(readable).order;
    return mostly(values, (v) => parseDate(v, order) !== null);
  };
  const isAmounts = (i: number) => mostly(column(i).filter(Boolean), (v) => parseAmount(v, currency) !== null);
  const columns = [...Array(width).keys()];

  let date = named("posted", "transaction date", "date");
  if (date < 0 || !isDates(date)) date = columns.find(isDates) ?? -1;
  if (date < 0) return null;

  const out = named("debit", "withdrawal", "money out", "paid out");
  const inn = named("credit", "deposit", "money in", "paid in");
  let amount: CsvMapping["amount"] | null = null;
  if (out >= 0 && inn >= 0 && out !== inn) amount = { kind: "two", out, in: inn };
  else {
    const one = named("amount", "cad$", "cad");
    if (one >= 0 && isAmounts(one)) amount = { kind: "one", column: one, flip: false };
  }
  if (!amount) {
    const numeric = columns.filter((i) => i !== date && isAmounts(i));
    // Two columns where every row fills one or the other: money out and money in.
    const pair = numeric.find(
      (i, k) => numeric[k + 1] !== undefined && data.every((r) => !(r[i] ?? "") !== !(r[numeric[k + 1]!] ?? "")),
    );
    if (pair !== undefined) amount = { kind: "two", out: pair, in: numeric[numeric.indexOf(pair) + 1]! };
    else if (numeric.length > 0) amount = { kind: "one", column: numeric[0]!, flip: false };
  }
  if (!amount) return null;

  const used = new Set([date, ...(amount.kind === "one" ? [amount.column] : [amount.out, amount.in])]);
  let description = named("description", "payee", "merchant", "details", "name", "memo");
  if (description < 0 || used.has(description)) {
    const texts = columns.filter((i) => !used.has(i) && !isAmounts(i) && !isDates(i));
    description = texts.sort((a, b) => column(b).join("").length - column(a).join("").length)[0] ?? -1;
  }
  if (description < 0) return null;
  const second = header.findIndex((h, i) => i !== description && /description\s*2|memo/.test(h) && !used.has(i));
  return {
    hasHeader,
    date,
    dateOrder: guessDateOrder(column(date).filter((v) => parseDate(v, "mdy") ?? parseDate(v, "dmy"))).order,
    description: second >= 0 ? [description, second] : [description],
    amount,
  };
}

const mappedColumns = ({ date, description, amount }: CsvMapping) => [
  date,
  ...description,
  ...(amount.kind === "one" ? [amount.column] : [amount.out, amount.in]),
];

const columnNames = (row: readonly string[]) => row.slice(0, 100).map((c) => c.toLowerCase().slice(0, 100));

/**
 * The mapping with this file's names for its columns, to remember for the next file. A first row without
 * a name for every column in use, such as a title that changes with each file, isn't kept.
 */
export function withColumnNames(rows: readonly string[][], mapping: CsvMapping): CsvMapping {
  const { names: _last, ...rest } = mapping;
  const names = columnNames(rows[0] ?? []);
  return mapping.hasHeader && mappedColumns(mapping).every((c) => names[c]) ? { ...rest, names } : rest;
}

/**
 * The account's remembered mapping if this file is laid out like the last one, else a new guess. It's laid
 * out the same if the columns in use have the names they had. When the names aren't known, the remembered
 * columns have to read the file as well as a guess does. Either way, the date order is changed if another
 * one reads more of the dates.
 */
export function mappingFor(
  rows: readonly string[][],
  remembered: CsvMapping | null,
  currency: CurrencyCode,
): CsvMapping | null {
  const guess = guessMapping(rows, currency);
  if (!remembered) return guess;
  // Whether a card writes spending as positive can't be guessed, so what was set for the account stays.
  const fresh: CsvMapping | null =
    guess?.amount.kind === "one" && remembered.amount.kind === "one"
      ? { ...guess, amount: { ...guess.amount, flip: remembered.amount.flip } }
      : guess;

  const used = mappedColumns(remembered);
  const width = rows.reduce((most, r) => Math.max(most, r.length), 0);
  if (used.some((c) => c >= width)) return fresh;
  const { names } = remembered;
  const now = columnNames(rows[0] ?? []);
  if (names && used.some((c) => names[c] !== now[c])) return fresh;

  const data = rows.slice(remembered.hasHeader ? 1 : 0);
  const dates = data.map((r) => r[remembered.date] ?? "");
  const datesRead = (order: DateOrder) => dates.filter((d) => parseDate(d, order) !== null).length;
  const dateOrder = dateOrders.reduce(
    (best, order) => (datesRead(order) > datesRead(best) ? order : best),
    remembered.dateOrder,
  );
  const kept: CsvMapping = { ...remembered, dateOrder };
  if (names || !fresh) return kept;

  // Money out and money in are rarely both in one row, but an amount and a balance are in every one.
  const { amount } = kept;
  if (amount.kind === "two") {
    const filled = (cell: string | undefined) => !!parseAmount(cell ?? "", currency);
    if (data.filter((r) => filled(r[amount.out]) && filled(r[amount.in])).length * 2 > data.length) return fresh;
  }
  const before = readCsv(rows, kept, currency);
  const after = readCsv(rows, fresh, currency);
  const more = after.transactions.length - before.transactions.length;
  return more > 0 || (more === 0 && after.problems.length < before.problems.length) ? fresh : kept;
}

/** The transactions a mapping reads from the rows, and the rows it can't read. */
export function readCsv(rows: readonly string[][], mapping: CsvMapping, currency: CurrencyCode): ParsedFile {
  const problems: FileProblem[] = [];
  const read: BankTxn[] = [];
  rows.forEach((row, index) => {
    if (index === 0 && mapping.hasHeader) return;
    const number = index + 1;
    const date = parseDate(row[mapping.date] ?? "", mapping.dateOrder);
    if (!date) return problems.push({ row: number, message: `The date "${row[mapping.date] ?? ""}" can't be read.` });
    let amount: number | null;
    if (mapping.amount.kind === "one") {
      const value = parseAmount(row[mapping.amount.column] ?? "", currency);
      amount = value === null ? null : mapping.amount.flip ? -value : value;
    } else {
      const out = row[mapping.amount.out] ?? "";
      const inn = row[mapping.amount.in] ?? "";
      // Banks write money out as a positive number or a negative one; it's money out either way.
      const o = out ? parseAmount(out, currency) : 0;
      const i = inn ? parseAmount(inn, currency) : 0;
      amount = o === null || i === null || (!out && !inn) ? null : Math.abs(i) - Math.abs(o);
    }
    if (amount === null) return problems.push({ row: number, message: "The amount can't be read." });
    const description = mapping.description
      .map((c) => row[c] ?? "")
      .filter(Boolean)
      .join(" ")
      .replace(/\s+/g, " ")
      .slice(0, 500);
    read.push({ providerAccountId: FILE_ACCOUNT, date, amount, description, pending: false });
  });
  return { transactions: withProviderTxnIds(read), problems };
}

// ── OFX and QFX ───────────────────────────────────────────────────────────────

export interface OfxAccount {
  /** The bank's account number, as the file gives it. */
  id: string;
  /** The last four digits, for choosing between accounts. */
  mask: string;
  kind: "bank" | "card";
  file: ParsedFile;
}

/** The value of `<TAG>` in an OFX block, for both the SGML form (no closing tags) and XML. */
function field(block: string, tag: string): string | undefined {
  const m = new RegExp(`<${tag}>([^<\\r\\n]*)`, "i").exec(block);
  const value = m?.[1]?.trim();
  // &amp; last, or "&amp;lt;" would be decoded twice, to "<".
  return value
    ? value
        .replace(/&lt;/gi, "<")
        .replace(/&gt;/gi, ">")
        .replace(/&apos;/gi, "'")
        .replace(/&quot;/gi, '"')
        .replace(/&amp;/gi, "&")
    : undefined;
}

/** Whether the text is an OFX or QFX file rather than a CSV. */
export function isOfx(text: string): boolean {
  return /<OFX>/i.test(text.slice(0, 5000)) || /OFXHEADER/i.test(text.slice(0, 500));
}

/** Each account statement in an OFX or QFX file, with its transactions. */
export function parseOfx(text: string, currency: CurrencyCode): OfxAccount[] {
  const statements = text.split(/<(?=STMTRS>|CCSTMTRS>)/i).slice(1);
  return statements.map((statement) => {
    const kind = /^CCSTMTRS/i.test(statement) ? "card" : "bank";
    const id = field(statement, "ACCTID") ?? "";
    const problems: FileProblem[] = [];
    const read: (BankTxn & { providerTxnId?: string })[] = [];
    const blocks = statement.split(/<STMTTRN>/i).slice(1);
    blocks.forEach((raw, index) => {
      const block = raw.split(/<\/STMTTRN>|<\/BANKTRANLIST>/i)[0]!;
      const date = parseDate((field(block, "DTPOSTED") ?? "").slice(0, 8), "ymd");
      const amount = parseAmount(field(block, "TRNAMT") ?? "", currency);
      if (!date || amount === null) {
        problems.push({ row: index + 1, message: `Transaction ${index + 1} has no date or amount that can be read.` });
        return;
      }
      const name = field(block, "NAME") ?? field(block, "PAYEE") ?? "";
      const memo = field(block, "MEMO") ?? "";
      const description = (memo && !name.toLowerCase().includes(memo.toLowerCase()) ? `${name} ${memo}` : name || memo)
        .replace(/\s+/g, " ")
        .trim()
        .slice(0, 500);
      const fitId = field(block, "FITID");
      read.push({
        ...(fitId ? { providerTxnId: `ofx:${fitId}`.slice(0, 200) } : {}),
        providerAccountId: FILE_ACCOUNT,
        date,
        amount,
        description,
        pending: false,
      });
    });
    // A bank that repeats an ID in one file: keep the first, and derive IDs for the rest.
    const seen = new Set<string>();
    const unique = read.map((t) => {
      if (!t.providerTxnId || !seen.has(t.providerTxnId)) {
        if (t.providerTxnId) seen.add(t.providerTxnId);
        return t;
      }
      const { providerTxnId: _repeated, ...rest } = t;
      return rest;
    });
    const ledger = /<LEDGERBAL>([\s\S]*?)(<\/LEDGERBAL>|<AVAILBAL>|$)/i.exec(statement)?.[1] ?? "";
    const balanceAmount = parseAmount(field(ledger, "BALAMT") ?? "", currency);
    const balanceDate = parseDate((field(ledger, "DTASOF") ?? "").slice(0, 8), "ymd");
    return {
      id,
      mask: id.replace(/\D/g, "").slice(-4) || id.slice(-4),
      kind,
      file: {
        transactions: withProviderTxnIds(unique),
        problems,
        balance: balanceAmount !== null && balanceDate ? { amount: balanceAmount, date: balanceDate } : undefined,
      },
    };
  });
}
