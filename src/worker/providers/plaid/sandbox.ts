/**
 * Plaid Sandbox tools (technical design §9.4, testing the error paths), for the dev routes and the
 * Sandbox script. They only work with Sandbox keys: Plaid answers 400 to them in Production.
 *
 * - `sandboxPublicToken` makes a link without Plaid Link's window (`/sandbox/public_token/create`).
 *   The test user picks the data: `user_transactions_dynamic` gives pending transactions that post,
 *   and new ones on `/transactions/refresh`.
 * - `resetLogin` forces ITEM_LOGIN_REQUIRED (`/sandbox/item/reset_login`).
 * - `fireWebhook` asks Plaid to send a webhook (`/sandbox/item/fire_webhook`); it needs the Item's
 *   webhook URL to be reachable from the internet.
 */
import { z } from "zod";
import { type PlaidClient, emptySchema, sandboxPublicTokenSchema } from "./client";

export const SANDBOX_USERS = ["user_transactions_dynamic", "user_good"] as const;
export type SandboxUser = (typeof SANDBOX_USERS)[number];

export async function sandboxPublicToken(
  client: PlaidClient,
  options: { institutionId: string; user: SandboxUser; password?: string; webhookUrl: string | null },
): Promise<string> {
  const { public_token } = await client.call(
    "/sandbox/public_token/create",
    {
      institution_id: options.institutionId,
      initial_products: ["transactions"],
      options: {
        override_username: options.user,
        override_password: options.password ?? "pass_good",
        transactions: { days_requested: 90 },
        ...(options.webhookUrl ? { webhook: options.webhookUrl } : {}),
      },
    },
    sandboxPublicTokenSchema,
  );
  return public_token;
}

export async function resetLogin(client: PlaidClient, accessToken: string): Promise<void> {
  await client.call("/sandbox/item/reset_login", { access_token: accessToken }, z.object({ reset_login: z.boolean() }));
}

export const SANDBOX_WEBHOOK_CODES = [
  "SYNC_UPDATES_AVAILABLE",
  "NEW_ACCOUNTS_AVAILABLE",
  "PENDING_DISCONNECT",
  "USER_PERMISSION_REVOKED",
  "LOGIN_REPAIRED",
] as const;
export type SandboxWebhookCode = (typeof SANDBOX_WEBHOOK_CODES)[number];

export async function fireWebhook(client: PlaidClient, accessToken: string, code: SandboxWebhookCode): Promise<void> {
  await client.call(
    "/sandbox/item/fire_webhook",
    {
      access_token: accessToken,
      webhook_code: code,
      ...(code === "SYNC_UPDATES_AVAILABLE" ? { webhook_type: "TRANSACTIONS" } : { webhook_type: "ITEM" }),
    },
    emptySchema,
  );
}
