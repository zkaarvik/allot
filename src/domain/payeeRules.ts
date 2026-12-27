/**
 * Payee rules (product plan §5.4). Pure: a clean payee name from a bank's text, with Canadian bank
 * descriptors handled out of the box, and the rule that applies to a transaction.
 */

export type RuleMatch = "exact" | "starts_with" | "contains";

export interface RuleShape {
  id: string;
  match: RuleMatch;
  /** Stored normalized: see `normalise`. */
  pattern: string;
  payeeId: string | null;
  categoryId: string | null;
}

/** Text as rules compare it: lower case, single spaces, trimmed. */
export function normalise(text: string): string {
  return text.toLowerCase().replace(/\s+/g, " ").trim();
}

/** Words kept in capitals when a name is tidied. */
const ACRONYMS = new Set([
  "BC",
  "TD",
  "RBC",
  "BMO",
  "CIBC",
  "HSBC",
  "ATB",
  "PC",
  "CAA",
  "ICBC",
  "IKEA",
  "USA",
  "UK",
  "CRA",
  "TFSA",
  "RRSP",
  "ESSO",
  "A&W",
  "KFC",
  "H&M",
  "LCBO",
  "BCAA",
  "SAQ",
  "CPP",
  "EI",
]);
const PROVINCES = new Set([
  "BC",
  "AB",
  "SK",
  "MB",
  "ON",
  "QC",
  "NB",
  "NS",
  "PE",
  "NL",
  "YT",
  "NT",
  "NU",
  "WA",
  "CA",
  "NY",
  "OR",
]);
/** Cities banks add after a merchant's name, longest first so "NORTH VANCOUVER" goes before "VANCOUVER". */
const CITIES = [
  "NEW WESTMINSTER",
  "NORTH VANCOUVER",
  "WEST VANCOUVER",
  "PORT COQUITLAM",
  "MAPLE RIDGE",
  "SAN FRANCISCO",
  "LOS ANGELES",
  "VANCOUVER",
  "BURNABY",
  "RICHMOND",
  "SURREY",
  "COQUITLAM",
  "LANGLEY",
  "DELTA",
  "VICTORIA",
  "KELOWNA",
  "KAMLOOPS",
  "NANAIMO",
  "WHISTLER",
  "SQUAMISH",
  "TORONTO",
  "MISSISSAUGA",
  "OTTAWA",
  "MONTREAL",
  "CALGARY",
  "EDMONTON",
  "WINNIPEG",
  "HALIFAX",
  "SEATTLE",
  "BELLINGHAM",
  "BLAINE",
];

/** Tidies a name in capitals: "SAVE ON FOODS" becomes "Save On Foods", "BC HYDRO" stays "BC Hydro". */
export function tidyCase(name: string): string {
  if (/[a-z]/.test(name)) return name;
  return name
    .split(" ")
    .map((word) => {
      if (ACRONYMS.has(word)) return word;
      return word
        .toLowerCase()
        .replace(/(^|[-/(&])([a-z])/g, (_, before: string, letter: string) => before + letter.toUpperCase());
    })
    .join(" ");
}

/**
 * Card processors that put their own name before the shop's: "SQ *BLUEBIRD CAFE", "PAYPAL *STEAM GAMES".
 * The shop is what follows, unlike "AMAZON.CA*2K4J81", where that's a reference.
 */
const PROCESSOR = /^(?:SQ|TST|SP|PP|PAYPAL)\s*\*\s*(?=[^\s*])/;

/** Drops what banks add after a merchant's name: a reference, a store number, a city and province. */
function merchantPart(text: string): string {
  // "AMAZON.CA*2K4J81 AMAZON.CA ON": the part before the reference.
  let name = text.replace(PROCESSOR, "").split("*")[0]!.trim();
  const words = name.split(" ");
  // "TIM HORTONS #4412 TORONTO ON", "STARBUCKS 4553 VANCOUVER": cut at the first number after the name.
  const cut = words.findIndex((w, i) => i > 0 && /^#?\d+$/.test(w));
  if (cut > 0) name = words.slice(0, cut).join(" ");
  // "VIA RAIL CANADA INC MONTREAL QC": a province, then a city, at the end.
  for (let changed = true; changed;) {
    changed = false;
    const parts = name.split(" ");
    if (parts.length > 1 && PROVINCES.has(parts.at(-1)!)) {
      name = parts.slice(0, -1).join(" ");
      changed = true;
    }
    const city = CITIES.find((c) => name.endsWith(` ${c}`));
    if (city) {
      name = name.slice(0, -city.length - 1);
      changed = true;
    }
  }
  return name.trim();
}

/**
 * A clean payee name from a bank's description (product plan §5.4). Interac e-Transfers, pre-authorized
 * debits, bill payments and purchases converted from another currency are recognized; otherwise the
 * merchant's name is kept without the store number, reference and city.
 */
export function cleanName(description: string): string {
  let text = description.toUpperCase().replace(/\s+/g, " ").trim();
  if (!text) return "";

  // A purchase in another currency, already converted: "AMAZON.COM*US SEATTLE WA USD 23.00 @ 1.3912".
  text = text.replace(/\s+(USD|US|EUR|GBP|MXN|JPY|AUD)\s*\$?\s*\d[\d,]*\.\d{2}\s*@\s*[\d.]+.*$/, "").trim();

  // Interac e-Transfers, in the forms Canadian banks write them.
  const etransfer =
    /^(?:INTERAC\s+)?(?:E-?TRANSFER|E-?TFR|E-?TRF|ETRANSFER)\b\s*(.*)$/.exec(text) ??
    /^(?:SEND|RECEIVE|RCV)\s+E-?(?:TFR|TRF|TRANSFER)\s*(.*)$/.exec(text);
  if (etransfer || text.startsWith("INTERAC E-")) {
    // A reference such as "***Q3x" isn't a name.
    const rest = (etransfer?.[1] ?? "")
      .replace(/\*+\S*/g, "")
      .replace(/^[-:\s]+/, "")
      .trim();
    const received = /\b(RECEIVED|RECV|RCVD|DEPOSIT|AUTODEPOSIT|FROM|IN)\b/.test(text) || /^RECEIVE|^RCV/.test(text);
    const who =
      /\b(?:FROM|TO)\s+(.+)$/.exec(rest)?.[1] ??
      rest.replace(/^(RECEIVED|RECV|RCVD|SENT|SEND|DEPOSIT|AUTODEPOSIT)\b\s*/, "");
    const name = who.trim() ? tidyCase(who.trim()) : "";
    if (received) return name ? `Interac e-Transfer from ${name}` : "Interac e-Transfer received";
    return name ? `Interac e-Transfer to ${name}` : "Interac e-Transfer sent";
  }

  // A card payment as the card shows it.
  if (/^PAYMENT\s*(RECEIVED)?\s*[-,]?\s*THANK YOU/.test(text) || text.startsWith("PAYMENT - THANK YOU"))
    return "Payment received";

  // Pre-authorized debits and bill payments: the company is what follows.
  const prefixed =
    /^(?:PAD|PRE-?AUTH(?:ORI[SZ]ED)?(?:\s+DEBIT)?|PREAUTHORIZED DEBIT|AUTOMATIC PAYMENT|AUTO PAY|(?:ONLINE |INTERNET |TELEBANKING |MOBILE )?BILL (?:PAYMENT|PMT|PAY)|BILL PMT|BPY)\s*[-:]?\s+(.+)$/.exec(
      text,
    );
  if (prefixed?.[1]) text = prefixed[1];
  // "BC HYDRO PAYMENT", "SHAW BILL PAYMENT": the company before it.
  const suffixed = /^(.+?)\s+(?:BILL\s+)?(?:PAYMENT|PMT|PAD)$/.exec(text);
  if (suffixed?.[1]) text = suffixed[1];

  return tidyCase(merchantPart(text) || text);
}

/** Names a bank uses for anyone at all. Naming one of them says nothing about the next. */
const NOBODY = new Set([
  "interac e-transfer sent",
  "interac e-transfer received",
  "payment received",
  "payment",
  "bill payment",
  "purchase",
  "transfer",
  "cheque",
  "check",
  "deposit",
  "mobile deposit",
  "direct deposit",
  "withdrawal",
  "atm withdrawal",
  "abm withdrawal",
  "cash withdrawal",
  "debit memo",
  "credit memo",
  "sq",
  "tst",
  "sp",
  "pp",
  "paypal",
]);

/** The name in a bank's text, as the payee someone gives it is remembered by. Null when it names nobody. */
export function bankNameKey(description: string): string | null {
  const key = normalise(cleanName(description));
  return key && !NOBODY.has(key) ? key : null;
}

const specificity: Record<RuleMatch, number> = { exact: 0, starts_with: 1, contains: 2 };

/** Whether a rule matches any of the texts (each already normalized). */
export function ruleMatches(rule: Pick<RuleShape, "match" | "pattern">, texts: readonly string[]): boolean {
  return texts.some((text) => {
    if (!text) return false;
    if (rule.match === "exact") return text === rule.pattern;
    if (rule.match === "starts_with") return text.startsWith(rule.pattern);
    return text.includes(rule.pattern);
  });
}

/**
 * The rule for a transaction: of the rules that match its bank text or its payee's name, the most
 * specific (exact, then starts with, then contains, then the longest pattern). Null when none match.
 */
export function ruleFor<R extends RuleShape>(
  rules: readonly R[],
  text: { description?: string | null; name?: string | null },
): R | null {
  const texts = [text.description, text.name].filter((t): t is string => !!t).map(normalise);
  let best: R | null = null;
  for (const rule of rules) {
    if (!ruleMatches(rule, texts)) continue;
    if (
      !best ||
      specificity[rule.match] < specificity[best.match] ||
      (specificity[rule.match] === specificity[best.match] &&
        (rule.pattern.length > best.pattern.length ||
          (rule.pattern.length === best.pattern.length && rule.id < best.id)))
    ) {
      best = rule;
    }
  }
  return best;
}
