import { useNavigate } from "@tanstack/react-router";
import { type FormEvent, useState } from "react";
import { SEARCH_MAX } from "../../domain/registerSearch";
import { usePageTitle } from "../lib/pageTitle";
import { cx } from "../ui/cx";
import { inputClass } from "../ui/fieldStyles";
import { AccountNav } from "./AccountNav";

/** The phone's home screen (product plan §9): a search of every account, then the accounts with their counts to approve. */
export function PhoneAccounts({ planId }: { planId: string }) {
  usePageTitle("Accounts");
  return (
    <main className="flex w-full flex-col gap-3">
      {/* The header shows the name. */}
      <h1 className="sr-only">Accounts</h1>
      <FindTransactions planId={planId} />
      <AccountNav planId={planId} />
    </main>
  );
}

/** Opens All accounts with what was typed, where the search can be changed and filtered. */
function FindTransactions({ planId }: { planId: string }) {
  const navigate = useNavigate();
  const [text, setText] = useState("");
  const search = (event: FormEvent) => {
    event.preventDefault();
    const q = text.trim();
    if (q) void navigate({ to: "/plans/$planId/accounts", params: { planId }, search: { view: "all", q } });
  };
  return (
    <search aria-label="Transactions">
      <form onSubmit={search} className="relative">
        <svg
          aria-hidden="true"
          viewBox="0 0 16 16"
          className="pointer-events-none absolute top-1/2 left-3.5 size-[18px] -translate-y-1/2 text-slate"
        >
          <circle cx="7" cy="7" r="4.5" fill="none" stroke="currentColor" strokeWidth="1.8" />
          <path d="m10.5 10.5 3.2 3.2" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" />
        </svg>
        <input
          type="search"
          enterKeyHint="search"
          autoComplete="off"
          aria-label="Search the transactions"
          placeholder="Search transactions"
          maxLength={SEARCH_MAX}
          value={text}
          onChange={(e) => setText(e.target.value)}
          className={cx(inputClass, "pl-10.5 [&::-webkit-search-cancel-button]:hidden")}
        />
      </form>
    </search>
  );
}
