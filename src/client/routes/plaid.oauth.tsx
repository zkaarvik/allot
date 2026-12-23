import { createFileRoute } from "@tanstack/react-router";
import { PlaidOAuthReturn } from "../plaid/PlaidOAuthReturn";

export const Route = createFileRoute("/plaid/oauth")({
  component: PlaidOAuthReturn,
});
