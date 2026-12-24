/**
 * The Fake provider (technical design §9.5): a pull provider like Plaid, for development and tests.
 * Its data comes from `generate.ts`; its clock and switches from `state.ts`. It behaves as Plaid does
 * where Allot depends on it: a first sync goes back 90 days, a posting comes as the posted transaction
 * (pointing at the pending one) plus the pending one removed, pages hold at most 100 changes, and a
 * broken login or a bank that's down fails the sync with the matching error.
 */
import { ulid } from "ulid";
import type { ProviderAccount } from "../../../domain/bank/types";
import { addDays } from "../../../domain/dates";
import {
  ProviderError,
  type PullProvider,
  type ProviderConnection,
  type ProviderContext,
  type WebhookAction,
} from "../types";
import {
  FAKE_INSTITUTIONS,
  FIRST_SYNC_DAYS,
  type FakeAccount,
  type FakeInstitutionId,
  balancesOn,
  changesBetween,
  fakeAccounts,
  fakeInstitutionIds,
} from "./generate";
import { fakeSwitchesFor, fakeToday, setFakeSwitch } from "./state";

export const FAKE_PAGE_SIZE = 100;

/**
 * The cursor: the first date the link covers, the day the last finished sync reached (null before the
 * first), and for a sync in progress, the day it's heading to and how many changes it has sent.
 */
interface FakeCursor {
  from: string;
  synced: string | null;
  target: string | null;
  offset: number;
}

function institutionOf(itemId: string): FakeInstitutionId {
  const id = itemId.split("-")[1];
  if (!id || !(id in FAKE_INSTITUTIONS)) throw new ProviderError("invalid", "This isn't a Fake bank link.", itemId);
  return id as FakeInstitutionId;
}

async function checkSwitches(ctx: ProviderContext, connection: ProviderConnection) {
  const switches = await fakeSwitchesFor(ctx.env.DB, connection.providerItemId);
  if (switches.has("revoked"))
    throw new ProviderError("revoked", "The person withdrew access at the bank.", "USER_PERMISSION_REVOKED");
  if (switches.has("login_broken"))
    throw new ProviderError("login_required", "The bank needs the login again.", "ITEM_LOGIN_REQUIRED");
  if (switches.has("down")) throw new ProviderError("unavailable", "The bank isn't answering.", "INSTITUTION_DOWN");
  return switches;
}

async function sha256Hex(text: string): Promise<string> {
  const digest = await crypto.subtle.digest("SHA-256", new TextEncoder().encode(text));
  return [...new Uint8Array(digest)].map((b) => b.toString(16).padStart(2, "0")).join("");
}

const WEBHOOK_ACTIONS: Record<string, WebhookAction> = {
  SYNC_UPDATES_AVAILABLE: { kind: "sync" },
  ITEM_LOGIN_REQUIRED: { kind: "status", status: "login_required", detail: "ITEM_LOGIN_REQUIRED" },
  PENDING_EXPIRATION: { kind: "status", status: "pending_expiration", detail: "PENDING_EXPIRATION" },
  PENDING_DISCONNECT: { kind: "status", status: "pending_disconnect", detail: "PENDING_DISCONNECT" },
  USER_PERMISSION_REVOKED: { kind: "status", status: "revoked", detail: "USER_PERMISSION_REVOKED" },
  NEW_ACCOUNTS_AVAILABLE: { kind: "new_accounts" },
};

function toProviderAccount({ providerAccountId, name, mask, type, subtype, currency }: FakeAccount): ProviderAccount {
  return { providerAccountId, name, mask, type, subtype, ...(currency ? { currency } : {}) };
}

export const fakeProvider: PullProvider = {
  kind: "pull",
  name: "fake",

  async createLinkSession(ctx, mode) {
    // Signing in again fixes a broken login, as it would at a real bank.
    if (mode.mode === "update") await setFakeSwitch(ctx.env.DB, mode.connection.providerItemId, "login_broken", false);
    return {
      token: `fake-link-${ulid(ctx.now)}`,
      expiresAt: ctx.now + 30 * 60 * 1000,
      institutions: fakeInstitutionIds.map((id) => ({ id, name: FAKE_INSTITUTIONS[id].name })),
      today: await fakeToday(ctx.env.DB, ctx.now, ctx.timeZone),
    };
  },

  async completeLink(ctx, result) {
    const institution = (result.institutionId ?? result.publicToken.replace(/^fake-public-/, "")) as FakeInstitutionId;
    if (!(institution in FAKE_INSTITUTIONS))
      throw new ProviderError("invalid", "The Fake bank has no institution by that name.", institution);
    const itemId = `fake-${institution}-${ulid(ctx.now).toLowerCase()}`;
    return {
      connection: {
        providerItemId: itemId,
        accessToken: `fake-access-${itemId}`,
        institutionId: institution,
        institutionName: FAKE_INSTITUTIONS[institution].name,
      },
      accounts: fakeAccounts(itemId, institution, false).map(toProviderAccount),
    };
  },

  async syncPage(ctx, connection) {
    const switches = await checkSwitches(ctx, connection);
    const today = await fakeToday(ctx.env.DB, ctx.now, ctx.timeZone);
    const cursor: FakeCursor = connection.cursor
      ? (JSON.parse(connection.cursor) as FakeCursor)
      : { from: addDays(today, -FIRST_SYNC_DAYS), synced: null, target: null, offset: 0 };
    // A sync in progress keeps heading to the day it started for, even if the clock moves meanwhile.
    const target = cursor.target ?? today;
    if (cursor.synced !== null && cursor.synced >= target) {
      return {
        added: [],
        modified: [],
        removed: [],
        nextCursor: JSON.stringify({ ...cursor, target: null, offset: 0 }),
        hasMore: false,
      };
    }
    const accounts = fakeAccounts(
      connection.providerItemId,
      institutionOf(connection.providerItemId),
      switches.has("new_accounts"),
    );
    const changes = changesBetween(connection.providerItemId, accounts, cursor.from, cursor.synced, target);
    const all = [
      ...changes.added.map((t) => ({ kind: "added" as const, t })),
      ...changes.modified.map((t) => ({ kind: "modified" as const, t })),
      ...changes.removed.map((r) => ({ kind: "removed" as const, r })),
    ];
    const page = all.slice(cursor.offset, cursor.offset + FAKE_PAGE_SIZE);
    const hasMore = cursor.offset + FAKE_PAGE_SIZE < all.length;
    const next: FakeCursor = hasMore
      ? { ...cursor, target, offset: cursor.offset + FAKE_PAGE_SIZE }
      : { from: cursor.from, synced: target, target: null, offset: 0 };
    return {
      added: page.flatMap((c) => (c.kind === "added" ? [c.t] : [])),
      modified: page.flatMap((c) => (c.kind === "modified" ? [c.t] : [])),
      removed: page.flatMap((c) => (c.kind === "removed" ? [c.r] : [])),
      nextCursor: JSON.stringify(next),
      hasMore,
    };
  },

  async refresh() {
    // The Fake bank is always up to date with its clock.
  },

  async accounts(ctx, connection) {
    const switches = await checkSwitches(ctx, connection);
    const today = await fakeToday(ctx.env.DB, ctx.now, ctx.timeZone);
    const accounts = fakeAccounts(
      connection.providerItemId,
      institutionOf(connection.providerItemId),
      switches.has("new_accounts"),
    );
    return {
      accounts: accounts.map(toProviderAccount),
      balances: balancesOn(connection.providerItemId, accounts, today, ctx.now),
    };
  },

  async parseWebhook(_ctx, request) {
    const body = await request.text();
    let parsed: { webhook_code?: unknown; item_id?: unknown };
    try {
      parsed = JSON.parse(body) as typeof parsed;
    } catch {
      return null;
    }
    if (
      typeof parsed.webhook_code !== "string" ||
      typeof parsed.item_id !== "string" ||
      !parsed.item_id.startsWith("fake-")
    )
      return null;
    return {
      providerItemId: parsed.item_id,
      code: parsed.webhook_code,
      bodyHash: await sha256Hex(body),
      action: WEBHOOK_ACTIONS[parsed.webhook_code] ?? { kind: "ignore" },
    };
  },

  async remove() {
    // Nothing is held at the Fake bank.
  },
};
