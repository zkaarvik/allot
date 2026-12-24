/**
 * The Fake bank's data (technical design §9.5, product plan §7.4). Pure and deterministic: what a fake
 * bank shows on a given day is worked out from the link's seed and that day, so syncing is the
 * difference between the day last synced and today, and the only state kept is the clock and a few
 * switches (`state.ts`). Everything here is made up.
 *
 * Each day can bring: payroll, rent, bills, groceries, coffee (sometimes two identical ones), transit,
 * restaurant meals whose tip changes the amount when they post, gas pre-authorizations that change while
 * pending, holds that vanish, foreign purchases converted to CAD, refunds, fees, interest, e-Transfers
 * in, and a card payment that shows on both the chequing account and the card.
 */
import type { ProviderAccount, ProviderBalance } from "../../../domain/bank/types";
import { addDays, daysBetween } from "../../../domain/dates";
import { hash128, hashHex } from "../../../domain/hash";

/** No fake bank has anything before this day. */
export const FAKE_EPOCH = "2026-01-01";
/** How far back the first sync of a new link goes, as with Plaid's `days_requested`. */
export const FIRST_SYNC_DAYS = 90;
/** The longest a fake transaction stays pending. */
const MAX_PENDING_DAYS = 3;

type Profile = "chequing" | "savings" | "small_chequing" | "card" | "cash" | "investment";

interface FakeAccountSpec {
  key: string;
  name: string;
  mask: string;
  type: ProviderAccount["type"];
  subtype: string;
  /** Balance on `FAKE_EPOCH`, Allot's sign (owing is negative). */
  opening: number;
  profile: Profile;
  /** Only listed once the "new accounts" switch is on (NEW_ACCOUNTS_AVAILABLE). */
  later?: boolean;
  /** Left out for Canadian dollars. */
  currency?: string;
}

export const FAKE_INSTITUTIONS = {
  rbc: {
    name: "RBC",
    accounts: [
      {
        key: "chq",
        name: "RBC Chequing",
        mask: "4021",
        type: "depository",
        subtype: "checking",
        opening: 425_000,
        profile: "chequing",
      },
      {
        key: "sav",
        name: "RBC Savings",
        mask: "7710",
        type: "depository",
        subtype: "savings",
        opening: 1_200_000,
        profile: "savings",
      },
    ],
  },
  scotia: {
    name: "Scotiabank",
    accounts: [
      {
        key: "chq",
        name: "Scotiabank Chequing",
        mask: "3388",
        type: "depository",
        subtype: "checking",
        opening: 91_250,
        profile: "small_chequing",
      },
      {
        key: "usd",
        name: "Scotiabank U.S. Savings",
        mask: "6612",
        type: "depository",
        subtype: "savings",
        opening: 50_000,
        profile: "savings",
        later: true,
        currency: "USD",
      },
    ],
  },
  bmo: {
    name: "BMO",
    accounts: [
      {
        key: "card",
        name: "BMO Mastercard",
        mask: "1009",
        type: "credit",
        subtype: "credit card",
        opening: -85_000,
        profile: "card",
      },
    ],
  },
  wealthsimple: {
    name: "Wealthsimple",
    accounts: [
      {
        key: "cash",
        name: "Wealthsimple Cash",
        mask: "0042",
        type: "depository",
        subtype: "cash management",
        opening: 300_000,
        profile: "cash",
      },
      {
        key: "tfsa",
        name: "Wealthsimple TFSA",
        mask: "0043",
        type: "investment",
        subtype: "tfsa",
        opening: 2_150_000,
        profile: "investment",
      },
      {
        key: "rrsp",
        name: "Wealthsimple RRSP",
        mask: "0044",
        type: "investment",
        subtype: "rrsp",
        opening: 3_870_000,
        profile: "investment",
      },
    ],
  },
} as const satisfies Record<string, { name: string; accounts: readonly FakeAccountSpec[] }>;

export type FakeInstitutionId = keyof typeof FAKE_INSTITUTIONS;
export const fakeInstitutionIds = Object.keys(FAKE_INSTITUTIONS) as FakeInstitutionId[];

/** A bank account of one fake link. */
export interface FakeAccount extends FakeAccountSpec {
  providerAccountId: string;
}

export function fakeAccounts(seed: string, institution: FakeInstitutionId, withLater: boolean): FakeAccount[] {
  return (FAKE_INSTITUTIONS[institution].accounts as readonly FakeAccountSpec[])
    .filter((a) => withLater || !a.later)
    .map((a) => ({ ...a, providerAccountId: `${seed}-${a.key}` }));
}

/** A purchase or deposit as it happens, before the pending → posted life it has at the bank. */
interface Happening {
  description: string;
  merchantName?: string;
  /** The final amount, Allot's sign. */
  amount: number;
  /** Days it stays pending; 0 posts at once. */
  pendingDays: number;
  /** The amount while pending, if different (a tip added when it posts). */
  pendingAmount?: number;
  /** A pre-authorization: pending at `pendingAmount` for a day, then at `amount` until it posts. */
  preAuthorised?: boolean;
  /** A hold that disappears instead of posting. */
  vanishes?: boolean;
}

/** A transaction as the bank shows it on one day. */
export interface FakeTxn {
  providerTxnId: string;
  providerAccountId: string;
  date: string;
  amount: number;
  description: string;
  merchantName?: string;
  pending: boolean;
  pendingProviderTxnId?: string;
  currency?: string;
}

/** A seeded random number source for one account and day (mulberry32). */
function random(...parts: string[]) {
  let a = hash128(parts.join("|"))[0];
  return {
    next(): number {
      a = (a + 0x6d2b79f5) | 0;
      let t = Math.imul(a ^ (a >>> 15), 1 | a);
      t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
      return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
    },
    /** Whole cents between `min` and `max` dollars. */
    dollars(min: number, max: number): number {
      return Math.round((min + this.next() * (max - min)) * 100);
    },
    chance(p: number): boolean {
      return this.next() < p;
    },
    pick<T>(items: readonly T[]): T {
      return items[Math.floor(this.next() * items.length)]!;
    },
  };
}

const GROCERS = [
  { description: "SAVE ON FOODS #912", merchantName: "Save-On-Foods" },
  { description: "REAL CDN SUPERSTORE #1523", merchantName: "Real Canadian Superstore" },
  { description: "SAFEWAY #4931", merchantName: "Safeway" },
] as const;

const CARD_SHOPS = [
  { description: "AMAZON.CA*2K4J81 AMAZON.CA ON", merchantName: "Amazon", min: 12, max: 140 },
  { description: "UBER CANADA/UBEREATS TORONTO", merchantName: "Uber Eats", min: 18, max: 65 },
  { description: "CINEPLEX #4421 VANCOUVER", merchantName: "Cineplex", min: 14, max: 48 },
  { description: "LONDON DRUGS 12 VANCOUVER", merchantName: "London Drugs", min: 8, max: 90 },
  { description: "STARBUCKS 4553 VANCOUVER", merchantName: "Starbucks", min: 5, max: 12 },
] as const;

function lastDayOfMonth(date: string): boolean {
  return addDays(date, 1).slice(8, 10) === "01";
}

/** What happens in one account on one day. */
function happenings(seed: string, account: FakeAccount, date: string): Happening[] {
  const r = random(seed, account.key, date);
  const day = Number(date.slice(8, 10));
  const month = Number(date.slice(5, 7));
  const weekday = new Date(`${date}T12:00:00Z`).getUTCDay(); // 0 is Sunday
  const out: Happening[] = [];

  switch (account.profile) {
    case "chequing": {
      if (weekday === 5 && daysBetween("2026-01-02", date) % 14 === 0)
        out.push({
          description: "ACME LOGISTICS PAYROLL",
          merchantName: "Acme Logistics",
          amount: 284_615,
          pendingDays: 0,
        });
      if (day === 1) out.push({ description: "E-TRANSFER SENT RENT", amount: -195_000, pendingDays: 0 });
      if (day === 18 && month % 2 === 1)
        out.push({
          description: "BC HYDRO PAYMENT",
          merchantName: "BC Hydro",
          amount: -r.dollars(80, 140),
          pendingDays: 0,
        });
      if (day === 20)
        out.push({ description: "BMO MASTERCARD PAYMENT", merchantName: "BMO", amount: -80_000, pendingDays: 1 });
      if (day === 3 || day === 17)
        out.push({ description: "INTERAC E-TRANSFER RECEIVED", amount: r.dollars(20, 120), pendingDays: 0 });
      if (weekday === 1)
        out.push({
          description: "COMPASS ACCOUNT VANCOUVER",
          merchantName: "Compass Card",
          amount: -5_000,
          pendingDays: 1,
        });
      if (weekday === 3 || weekday === 6) {
        const grocer = r.pick(GROCERS);
        out.push({ ...grocer, amount: -r.dollars(40, 160), pendingDays: 1 });
      }
      if (r.chance(0.4)) {
        const coffee = {
          description: "TIM HORTONS #2241",
          merchantName: "Tim Hortons",
          amount: -r.dollars(2, 9),
          pendingDays: 1,
        };
        out.push(coffee);
        // Two identical purchases in one day: they must stay two transactions.
        if (r.chance(0.25)) out.push({ ...coffee });
      }
      if (weekday === 5) {
        // Pending without the tip; posts two days later with it.
        const bill = r.dollars(30, 70);
        out.push({
          description: "EARLS KITCHEN + BAR",
          merchantName: "Earls",
          amount: -Math.round(bill * 1.18),
          pendingAmount: -bill,
          pendingDays: 2,
        });
      }
      if (weekday === 0)
        out.push({
          description: "PETRO-CANADA 4410",
          merchantName: "Petro-Canada",
          amount: -r.dollars(45, 80),
          pendingAmount: -100,
          preAuthorised: true,
          pendingDays: 2,
        });
      if (lastDayOfMonth(date)) out.push({ description: "MONTHLY ACCOUNT FEE", amount: -495, pendingDays: 0 });
      break;
    }
    case "small_chequing": {
      if (day === 5)
        out.push({ description: "INTERAC E-TRANSFER RECEIVED", amount: r.dollars(50, 200), pendingDays: 0 });
      if (r.chance(0.15))
        out.push({
          description: "SHOPPERS DRUG MART #2208",
          merchantName: "Shoppers Drug Mart",
          amount: -r.dollars(6, 45),
          pendingDays: 1,
        });
      if (lastDayOfMonth(date)) out.push({ description: "MONTHLY PLAN FEE", amount: -1_695, pendingDays: 0 });
      break;
    }
    case "savings":
      if (lastDayOfMonth(date)) out.push({ description: "INTEREST PAID", amount: r.dollars(10, 25), pendingDays: 0 });
      break;
    case "card": {
      const count = Math.floor(r.next() * 3);
      for (let i = 0; i < count; i++) {
        const shop = r.pick(CARD_SHOPS);
        out.push({
          description: shop.description,
          merchantName: shop.merchantName,
          amount: -r.dollars(shop.min, shop.max),
          pendingDays: 1 + Math.floor(r.next() * 2),
        });
      }
      if (r.chance(0.05)) {
        // Charged in US dollars; the bank shows the converted amount.
        const usd = r.dollars(10, 60);
        out.push({
          description: `AMAZON.COM*US SEATTLE WA USD ${(usd / 100).toFixed(2)} @ 1.3912`,
          merchantName: "Amazon",
          amount: -Math.round(usd * 1.3912),
          pendingDays: 2,
        });
      }
      if (r.chance(0.03))
        out.push({ description: "BEST WESTERN HOLD KELOWNA", amount: -20_000, pendingDays: 3, vanishes: true });
      if (day === 25 && month % 2 === 0)
        out.push({
          description: "AMAZON.CA REFUND",
          merchantName: "Amazon",
          amount: r.dollars(15, 60),
          pendingDays: 0,
        });
      if (day === 21) out.push({ description: "PAYMENT RECEIVED - THANK YOU", amount: 80_000, pendingDays: 0 });
      if (day === 2) out.push({ description: "ANNUAL FEE INSTALMENT", amount: -1_000, pendingDays: 0 });
      break;
    }
    case "cash":
      if (day === 5) out.push({ description: "TRANSFER TO TFSA", amount: -50_000, pendingDays: 0 });
      if (lastDayOfMonth(date)) out.push({ description: "INTEREST", amount: r.dollars(8, 14), pendingDays: 0 });
      break;
    case "investment":
      if (day === 5 && account.key === "tfsa")
        out.push({ description: "CONTRIBUTION", amount: 50_000, pendingDays: 0 });
      break;
  }
  return out;
}

/** What the bank shows on `today` for transactions that happened on `date`. */
function shownOn(seed: string, account: FakeAccount, date: string, today: string): FakeTxn[] {
  const out: FakeTxn[] = [];
  happenings(seed, account, date).forEach((h, n) => {
    const id = hashHex(`${seed}|${account.key}|${date}|${n}`).slice(0, 24);
    const base = {
      providerAccountId: account.providerAccountId,
      description: h.description,
      ...(h.merchantName ? { merchantName: h.merchantName } : {}),
      ...(account.currency ? { currency: account.currency } : {}),
    };
    const age = daysBetween(date, today);
    if (h.pendingDays === 0) {
      out.push({ ...base, providerTxnId: id, date, amount: h.amount, pending: false });
    } else if (age < h.pendingDays) {
      const amount = h.preAuthorised
        ? age === 0
          ? (h.pendingAmount ?? h.amount)
          : h.amount
        : (h.pendingAmount ?? h.amount);
      out.push({ ...base, providerTxnId: `${id}p`, date, amount, pending: true });
    } else if (!h.vanishes) {
      out.push({
        ...base,
        providerTxnId: id,
        date: addDays(date, h.pendingDays),
        amount: h.amount,
        pending: false,
        pendingProviderTxnId: `${id}p`,
      });
    }
  });
  return out;
}

/** Everything the bank shows on `today` that happened on or after `from`, by ID. */
export function snapshot(
  seed: string,
  accounts: readonly FakeAccount[],
  from: string,
  today: string,
): Map<string, FakeTxn> {
  const out = new Map<string, FakeTxn>();
  const start = from < FAKE_EPOCH ? FAKE_EPOCH : from;
  for (let date = start; date <= today; date = addDays(date, 1)) {
    for (const account of accounts) for (const t of shownOn(seed, account, date, today)) out.set(t.providerTxnId, t);
  }
  return out;
}

/** What changed at the bank between two days, as a sync reports it. */
export function changesBetween(
  seed: string,
  accounts: readonly FakeAccount[],
  from: string,
  since: string | null,
  today: string,
): { added: FakeTxn[]; modified: FakeTxn[]; removed: { providerTxnId: string }[] } {
  const now = snapshot(seed, accounts, from, today);
  const before = since === null ? new Map<string, FakeTxn>() : snapshot(seed, accounts, from, since);
  const added: FakeTxn[] = [];
  const modified: FakeTxn[] = [];
  const removed: { providerTxnId: string }[] = [];
  for (const [id, t] of now) {
    const was = before.get(id);
    if (!was) added.push(t);
    else if (was.amount !== t.amount || was.date !== t.date || was.description !== t.description) modified.push(t);
  }
  for (const id of before.keys()) if (!now.has(id)) removed.push({ providerTxnId: id });
  return { added, modified, removed };
}

/** Balances on `today`: everything posted since the epoch; available also counts pending. */
export function balancesOn(
  seed: string,
  accounts: readonly FakeAccount[],
  today: string,
  asOf: number,
): ProviderBalance[] {
  const all = snapshot(seed, accounts, addDays(FAKE_EPOCH, -MAX_PENDING_DAYS), today);
  return accounts.map((a) => {
    let posted = a.opening;
    let pending = 0;
    for (const t of all.values()) {
      if (t.providerAccountId !== a.providerAccountId) continue;
      if (t.pending) pending += t.amount;
      else posted += t.amount;
    }
    return {
      providerAccountId: a.providerAccountId,
      current: posted,
      available: a.type === "depository" ? posted + pending : null,
      asOf,
    };
  });
}
