import { useInfiniteQuery, useQuery, useQueryClient } from "@tanstack/react-query";
import { useCurrency, usePlanSettings } from "../lib/planSettings";
import { useNavigate } from "@tanstack/react-router";
import { defaultRangeExtractor, type Range, useWindowVirtualizer } from "@tanstack/react-virtual";
import {
  type ReactNode,
  useCallback,
  useEffect,
  useEffectEvent,
  useId,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
} from "react";
import { dayLabel } from "../../domain/dates";
import { cents } from "../../domain/money";
import { todayIn } from "../../domain/months";
import { registerEms } from "../lib/amountEms";
import { approvalsQuery, readyToApprove } from "../lib/approvals";
import { showAmountRoom } from "../lib/columnWidths";
import { useReadOnly } from "../lib/connection";
import { connectionsQuery, sourcesByAccount } from "../lib/connections";
import { lastAccount, startingAccount } from "../lib/lastAccount";
import { useOld } from "../lib/oldFigures";
import { type AccountSummary, accountsQuery, owesOnCard, planKeys } from "../lib/plan";
import { usePageTitle } from "../lib/pageTitle";
import { usePayeesAhead } from "../lib/payees";
import { useShortcuts } from "../lib/shortcuts";
import { useToday } from "../lib/thisMonth";
import { revealToast, showToast } from "../lib/toast";
import { undoKeys } from "../lib/undoKey";
import { useNarrow } from "../lib/useBeside";
import {
  type CategoryGroup,
  categoriesQuery,
  isListed,
  type RegisterTransaction,
  registerQuery,
  useSetCleared,
} from "../lib/register";
import {
  approvalsShown,
  type FilterQuery,
  filterQuery,
  NO_FILTERS,
  type RegisterFilters,
} from "../lib/registerFilters";
import { ClearedToggle } from "../ui/ClearedToggle";
import { SharedMarker } from "../ui/SharedMarker";
import { transactionSharedState, usePlanPair, useShareLines } from "../lib/sharing";
import { NotFound } from "../NoPage";
import { Button } from "../ui/Button";
import { clipped } from "../ui/clipped";
import { ColumnName, ColumnNames } from "../ui/ColumnName";
import { cx } from "../ui/cx";
import { Dims } from "../ui/Dims";
import { useOpener } from "../ui/focus";
import { Key } from "../ui/Key";
import { MenuArea, type MenuPoint, onRightClick } from "../ui/Menu";
import { Money } from "../ui/Money";
import { LoadingPanel } from "../ui/LoadingPanel";
import { Panel } from "../ui/Panel";
import { SwipeRow } from "../ui/SwipeRow";
import { HEADER_HEIGHT, headingClass, StickyHeader, titleRowClass, underHeader } from "../ui/StickyHeader";
import { AccountMenu } from "./AccountMenu";
import { AddAccountDialog } from "./AddAccountDialog";
import { BankLine } from "./BankLine";
import { BulkBar } from "./BulkBar";
import { FilterBar } from "./FilterBar";
import { PhoneRowText } from "./PhoneRowText";
import { ReconcileDialog } from "./ReconcileDialog";
import {
  NOTHING,
  nothingToShare,
  type Selection,
  SELECT_LIMIT,
  sharedLineIds,
  shareRefusal,
  toggled,
} from "./selection";
import { ToApprove } from "./ToApprove";
import { Upcoming } from "./Upcoming";
import { TransactionDialog } from "./TransactionDialog";
import { TransactionMenu } from "./TransactionMenu";
import { SplitRows } from "./SplitRows";
import type { Saved } from "./useSaveDraft";
import { AddRow, EditRow, type Field, NEW_ROW } from "./EditRow";
import { columns, focusedIn, focusRow, moveOf, type RowEditing, rowsOf, useRowEditing, useWide } from "./rows";
import { draftFrom, newDraft, type RowLabels, rowLabels, type TransactionDraft } from "./transactionForm";

/** What the dialog is open on: a draft, with the saved transaction it came from, and how to approve it when it waits for that. */
export interface OpenTransaction {
  draft: TransactionDraft;
  /** Whether the draft has changes from its row that aren't saved yet. */
  changed?: boolean;
  transaction?: RegisterTransaction;
  onApprove?: (categoryId: string | null, saved: boolean) => void;
}

interface RegisterProps {
  planId: string;
  accountId?: string;
  filters: RegisterFilters;
  setFilters: (change: RegisterFilters) => void;
}

/** One account's transactions, or every account's, newest first (product plan §5.3). */
export function Register({ planId, accountId, filters, setFilters }: RegisterProps) {
  const queryClient = useQueryClient();
  const navigate = useNavigate();
  const accounts = useQuery(accountsQuery(planId));
  const categories = useQuery(categoriesQuery(planId));
  const payeesAhead = usePayeesAhead(planId);
  const [open, setOpen] = useState<OpenTransaction | null>(null);
  const wide = useWide();
  const pair = usePlanPair(planId);
  const today = useToday();
  const query = filterQuery(filters, today, accountId);
  const toApprove = approvalsShown(query);
  const waiting = useInfiniteQuery(approvalsQuery(planId, accountId, toApprove === "needs-category"));
  // A row or its details asked for before the categories are there opens once they are: one typed until then would
  // find nothing, and be lost. Not "isPending", which offline could stay so.
  const awaitingCategories = categories.isLoading;
  const editor = useRowEditing(!awaitingCategories);
  /** The row for adding, with a key so each one added leaves a fresh row. */
  const [adding, setAdding] = useState<{ key: number; draft: TransactionDraft }>({
    key: 0,
    draft: newDraft("", today),
  });
  const [reconciling, setReconciling] = useState(false);
  const [addingAccount, setAddingAccount] = useState(false);
  // Another account's register starts without the row: it would add to the account it was opened in.
  const { editing, done } = editor;
  const [addingIn, setAddingIn] = useState(accountId);
  if (addingIn !== accountId) {
    setAddingIn(accountId);
    if (editing?.id === NEW_ROW) done();
  }

  const addingNow = wide && editing?.id === NEW_ROW;
  const opener = useOpener(addingNow);

  /** Changes the filters, unless a row has changes that aren't saved: filtering could take the row away. */
  const changeFilters = (change: RegisterFilters) => {
    if (editor.dirty) {
      editor.hold();
      return false;
    }
    editor.done();
    setFilters(change);
    return true;
  };

  const list = accounts.data?.accounts ?? [];
  const account = accountId ? list.find((a) => a.id === accountId) : undefined;

  usePageTitle(!accountId ? "All accounts" : account ? account.name : accounts.data ? "Page not found" : null);

  if (accountId && accounts.data && !account) return <NotFound planId={planId} inMain />;

  const start = account ?? startingAccount(list, lastAccount(planId));
  // Not before the categories are there: a category typed until then would find nothing, and be lost.
  const canAdd = start !== undefined && !start.closed && !categories.isPending;
  const add = () => {
    const draft = newDraft(start?.id ?? "", today);
    if (editor.dirty) editor.hold();
    else {
      setAdding((a) => ({ key: a.key + 1, draft }));
      editor.edit(NEW_ROW, "payee");
    }
  };

  /** One added or changed that this register doesn't show, such as one that doesn't match the search, is said on the screen. */
  const sayUnlessListed = ({ activityId, transactionIds }: Saved) => {
    // Scheduled ones are listed in Upcoming, which a search hides.
    const listed = transactionIds
      ? isListed(queryClient.getQueryData(registerQuery(planId, accountId, query).queryKey), transactionIds)
      : !query;
    if (!listed) revealToast(activityId);
  };

  const addRow = addingNow && (
    <AddRow
      key={adding.key}
      planId={planId}
      draft={adding.draft}
      grid={accountId ? columns.one : columns.all}
      showAccount={!accountId}
      accounts={list}
      groups={categories.data?.groups ?? []}
      onDone={editor.done}
      onDirty={editor.setDirty}
      nudge={editor.nudge}
      onHeld={editor.hold}
      onSaved={sayUnlessListed}
      onAdded={(draft) => {
        editor.setDirty(false);
        setAdding((a) => ({ key: a.key + 1, draft: newDraft(draft.accountId, draft.date) }));
      }}
      onMore={(draft) => {
        editor.done();
        setOpen({ draft });
      }}
    />
  );

  const menu = account && <AccountMenu planId={planId} account={account} accounts={list} />;
  // One main button at a time: while something is ready to approve, that's it.
  const approving = toApprove !== "none" && readyToApprove(waiting.data?.transactions ?? []).length > 0;
  const addButton = (
    <Button
      {...payeesAhead}
      ref={opener}
      saves
      variant={approving ? "secondary" : "primary"}
      size="small"
      isDisabled={!canAdd}
      onPress={add}
    >
      Add a transaction
    </Button>
  );

  const filterBar = (
    <FilterBar
      accountId={accountId}
      accounts={list}
      groups={categories.data?.groups ?? []}
      today={today}
      sharing={pair !== null}
      filters={filters}
      onChange={changeFilters}
      action={wide ? addButton : null}
    />
  );

  return (
    <>
      <RegisterHeader
        planId={planId}
        account={account}
        pending={accounts.isPending}
        menu={menu}
        onReconcile={() => setReconciling(true)}
      />
      {wide && filterBar}
      {/* A search covers the list below, so what it finds comes right after it; the list says how many wait.
          Those that need a category stay for that filter (`approvalsShown`). */}
      {toApprove !== "none" && (
        <ToApprove
          planId={planId}
          accountId={accountId}
          needsCategory={toApprove === "needs-category"}
          accounts={list}
          groups={categories.data?.groups ?? []}
          today={today}
          editor={editor}
          onOpen={setOpen}
        />
      )}
      {!query && (
        <Upcoming
          planId={planId}
          accountId={accountId}
          accounts={list}
          groups={categories.data?.groups ?? []}
          today={today}
          onOpen={setOpen}
        />
      )}
      {/* On a phone, what waits to be approved comes first. */}
      {!wide && filterBar}
      <TransactionList
        planId={planId}
        accountId={accountId}
        accounts={list}
        groups={categories.data?.groups ?? []}
        today={today}
        editor={editor}
        canAdd={canAdd}
        onAdd={add}
        noAccounts={accounts.data?.accounts.length === 0}
        onAddAccount={() => setAddingAccount(true)}
        addRow={addRow}
        onOpen={setOpen}
        onSaved={sayUnlessListed}
        query={query}
        onClear={() => changeFilters(NO_FILTERS)}
      />
      {account && (
        <ReconcileDialog
          planId={planId}
          account={account}
          accounts={list}
          isOpen={reconciling}
          onClose={() => setReconciling(false)}
        />
      )}
      {!accountId && (
        <AddAccountDialog
          planId={planId}
          isOpen={addingAccount}
          onClose={() => setAddingAccount(false)}
          onAdded={(added) =>
            void navigate({ to: "/plans/$planId/accounts/$accountId", params: { planId, accountId: added } })
          }
        />
      )}
      <TransactionDialog
        planId={planId}
        draft={awaitingCategories ? null : (open?.draft ?? null)}
        changed={open?.changed}
        transaction={open?.transaction}
        onApprove={open?.onApprove}
        accounts={list}
        groups={categories.data?.groups ?? []}
        onClose={() => setOpen(null)}
        // One to approve is listed above instead.
        onSaved={open?.onApprove ? undefined : sayUnlessListed}
      />
    </>
  );
}

interface RegisterHeaderProps {
  planId: string;
  account: AccountSummary | undefined;
  pending: boolean;
  /** The account's menu, beside its name, or on a phone at the end of the line under it. */
  menu: ReactNode;
  onReconcile: () => void;
}

function RegisterHeader({ account, pending, ...rest }: RegisterHeaderProps) {
  if (account) return <AccountHeader account={account} {...rest} />;
  return (
    <section aria-label="All accounts" className={titleRowClass}>
      <h1 className={headingClass}>{pending ? " " : "All accounts"}</h1>
    </section>
  );
}

/**
 * What's true of the account: its name and menu, its balances beside the bank's with reconciling them, and the
 * bank behind it. The name and balances stay at the top of the screen; the bank's line scrolls away under them.
 * In a narrow window, what the name needs room for moves out of that row: the parts of the balance have a line of
 * their own under it, and linking a bank goes with the bank's line.
 */
function AccountHeader({
  planId,
  account,
  menu,
  onReconcile,
}: Omit<RegisterHeaderProps, "account" | "pending"> & { account: AccountSummary }) {
  const { timeZone } = usePlanSettings();
  const today = useToday();
  const wide = useWide();
  const narrow = useNarrow();
  const old = useOld(planKeys.accounts(planId));
  const links = useQuery(connectionsQuery(planId)).data?.connections;
  const bank = sourcesByAccount(links ?? []).get(account.id)?.bank;
  const atBank = bank && bank.balanceCurrent !== null && !bank.otherCurrency ? cents(bank.balanceCurrent) : null;
  const uncleared = cents(account.balance - account.clearedBalance);
  const notes = [account.onBudget ? null : "Tracking account.", account.closed ? "Closed." : null]
    .filter(Boolean)
    .join(" ");
  /** What the balance is made of, and the bank's own, which stay together wherever they go. */
  const parts = (
    <>
      {atBank !== null && (
        <span>
          <Money amount={atBank} /> at the bank
        </span>
      )}
      {uncleared === 0 ? (
        <span>All cleared</span>
      ) : (
        <>
          <span>
            <Money amount={cents(account.clearedBalance)} /> cleared
          </span>
          <span>
            <Money amount={uncleared} /> not cleared
          </span>
        </>
      )}
    </>
  );
  return (
    <Dims amounts old={old}>
      <StickyHeader
        label={account.name}
        line={
          <>
            {wide && narrow && <p className="flex basis-full flex-wrap justify-end gap-x-3">{parts}</p>}
            {notes && <p>{notes}</p>}
            {!wide && atBank !== null && (
              <p>
                At the bank <Money amount={atBank} />.
              </p>
            )}
            <BankLine place="line" planId={planId} account={account} />
            {/* Out of the row above on a phone, which leaves the name its room. */}
            {!wide && <div className="-my-3 ml-auto">{menu}</div>}
            {wide && account.lastReconciledAt !== null && (
              <p>Reconciled {dayLabel(todayIn(timeZone, account.lastReconciledAt), today)}.</p>
            )}
          </>
        }
      >
        <div className="flex min-w-0 items-center gap-1 max-sm:flex-1">
          <MenuArea isDisabled={!wide} className="contents">
            <h1
              className={cx(headingClass, "max-sm:line-clamp-2 max-sm:text-[1.25rem] max-sm:leading-[1.1] sm:truncate")}
              title={account.name}
            >
              {account.name}
            </h1>
            {wide && menu}
          </MenuArea>
          {!narrow && <BankLine place="title" planId={planId} account={account} />}
        </div>
        {wide ? (
          <div className="flex flex-none items-center gap-5">
            <div className="text-right">
              <span className="sr-only">Balance</span>
              <span className="flex items-center justify-end gap-2 whitespace-nowrap">
                {!narrow && owesOnCard(account) && (
                  <span className="rounded-tab border border-marigold px-1.5 text-small leading-snug font-semibold">
                    To pay
                  </span>
                )}
                <Money
                  amount={cents(account.balance)}
                  tone={account.kind === "credit_card" ? "plain" : "balance"}
                  className="font-display text-[1.5rem] leading-[1.1] font-extrabold"
                />
              </span>
              {narrow ? (
                owesOnCard(account) && <p className="text-small leading-tight font-semibold">To pay</p>
              ) : (
                <p className="flex justify-end gap-x-3 text-small leading-tight whitespace-nowrap text-slate">
                  {parts}
                </p>
              )}
            </div>
            {!account.closed && (
              <Button saves size="small" aria-label="Reconcile the account" onPress={onReconcile}>
                Reconcile
              </Button>
            )}
          </div>
        ) : (
          <div className="flex-none text-right">
            <span className="sr-only">Balance</span>
            <Money
              amount={cents(account.balance)}
              tone={account.kind === "credit_card" ? "plain" : "balance"}
              className="block font-display text-[1.375rem] leading-[1.15] font-extrabold"
            />
            {/* What's to pay goes with the smaller text, which leaves the name its room. */}
            <p className="text-small leading-tight whitespace-nowrap text-slate">
              {owesOnCard(account) && <span className="font-semibold text-ink">To pay, </span>}
              {owesOnCard(account) ? "cleared" : "Cleared"} <Money amount={cents(account.clearedBalance)} />
            </p>
          </div>
        )}
      </StickyHeader>
    </Dims>
  );
}

interface TransactionListProps {
  planId: string;
  accountId: string | undefined;
  accounts: AccountSummary[];
  groups: CategoryGroup[];
  today: string;
  editor: RowEditing;
  canAdd: boolean;
  onAdd: () => void;
  /** Whether the plan has no accounts, not even closed ones. A transaction needs one first. */
  noAccounts: boolean;
  onAddAccount: () => void;
  /** The row for adding, when it's open: first in the list, whatever else the list has to show. */
  addRow: ReactNode;
  /** Opens the dialog for a transaction. */
  onOpen: (open: OpenTransaction) => void;
  /** A row was changed, and the registers have been read again. */
  onSaved: (saved: Saved) => void;
  /** The search and filters, or null when there are none. */
  query: FilterQuery | null;
  onClear: () => void;
}

function TransactionList({
  planId,
  accountId,
  accounts,
  groups,
  today,
  editor,
  canAdd,
  onAdd,
  noAccounts,
  onAddAccount,
  addRow,
  onOpen,
  onSaved,
  query,
  onClear,
}: TransactionListProps) {
  const currency = useCurrency();
  const options = registerQuery(planId, accountId, query);
  const register = useInfiniteQuery(options);
  const old = useOld(options.queryKey, register);
  const waiting = useInfiniteQuery(approvalsQuery(planId, accountId));
  /** Those above that match the filter too, when it's "Needs a category". */
  const matchesAbove = approvalsShown(query) === "needs-category";
  const above = useInfiniteQuery({ ...approvalsQuery(planId, accountId, true), enabled: matchesAbove });
  const aboveTotal = !matchesAbove ? 0 : above.isPending ? null : (above.data?.total ?? 0);
  const rows = useMemo(() => register.data?.pages.flatMap((p) => p.transactions) ?? [], [register.data]);
  // What waits to be approved has the same columns, so its amounts count too.
  const amountsEms = useMemo(
    () => registerEms([...rows, ...(waiting.data?.transactions ?? []), ...(above.data?.transactions ?? [])], currency),
    [rows, waiting.data, above.data, currency],
  );
  useLayoutEffect(() => showAmountRoom(amountsEms), [amountsEms]);
  const accountsById = useMemo(() => new Map(accounts.map((a) => [a.id, a])), [accounts]);
  const categoriesById = useMemo(() => new Map(groups.flatMap((g) => g.categories.map((c) => [c.id, c]))), [groups]);
  const table = accountId ? "one" : "all";
  const grid = columns[table];
  const wide = useWide();
  const readOnly = useReadOnly();
  const { editing, nudge } = editor;
  const saveCleared = useSetCleared(planId);
  const pair = usePlanPair(planId);
  const saveShared = useShareLines(planId).now;
  const savedFor = (t: RegisterTransaction) => (activityId: string) => onSaved({ activityId, transactionIds: [t.id] });
  const setCleared = (t: RegisterTransaction, cleared: boolean) => saveCleared(t, cleared, { onSaved: savedFor(t) });
  const share = (t: RegisterTransaction, on: boolean) => saveShared(sharedLineIds(t, on), on, savedFor(t));
  const editingIndex = editing ? rows.findIndex((t) => t.id === editing.id) : -1;

  // Rows ticked for a bulk edit. Another account or search starts with none.
  const [selection, setSelection] = useState(NOTHING);
  const scope = JSON.stringify([accountId ?? null, query]);
  const [selectedIn, setSelectedIn] = useState(scope);
  if (selectedIn !== scope) {
    setSelectedIn(scope);
    setSelection(NOTHING);
  }
  const selected = useMemo(() => rows.filter((t) => selection.ids.has(t.id)), [rows, selection]);

  /** The row that was right-clicked, and where. */
  const [menu, setMenu] = useState<{ id: string; at: MenuPoint } | null>(null);
  const menuRow = rows.find((t) => t.id === menu?.id);
  /** A ticked row's menu is for every ticked one. */
  const menuForSelected = menuRow !== undefined && selected.length > 1 && selection.ids.has(menuRow.id);

  /** The row that last had the focus, for the keys that move from it. */
  const [focusedId, setFocusedId] = useState<string | null>(null);
  const focusedIndex = focusedId === null ? -1 : rows.findIndex((t) => t.id === focusedId);

  // Some rows stay rendered when they scroll out of view: the one being changed, so its changes aren't lost, the one
  // with the focus and those beside it, and the first, which the keyboard comes to from what waits to be approved.
  const rangeExtractor = useCallback(
    (range: Range) => {
      const kept = [0, editingIndex, ...(focusedIndex >= 0 ? [focusedIndex - 1, focusedIndex, focusedIndex + 1] : [])];
      const indexes = new Set([...defaultRangeExtractor(range), ...kept.filter((i) => i >= 0 && i < range.count)]);
      return [...indexes].sort((a, b) => a - b);
    },
    [editingIndex, focusedIndex],
  );

  const listRef = useRef<HTMLUListElement>(null);
  const empty = rows.length === 0;
  const filtered = query !== null;
  const [scrollMargin, setScrollMargin] = useState(0);
  useLayoutEffect(() => {
    // The list scrolls with the page, so the virtualizer needs to know where the list starts. That
    // moves whenever what's above it changes height, such as the transactions to approve.
    const list = listRef.current;
    if (!list) return;
    const measure = () => {
      const top = list.getBoundingClientRect().top + window.scrollY;
      setScrollMargin((current) => (Math.abs(current - top) < 0.5 ? current : top));
    };
    measure();
    const observer = new ResizeObserver(measure);
    const panel = list.closest("section");
    for (let el = panel?.previousElementSibling; el; el = el.previousElementSibling) observer.observe(el);
    if (panel) observer.observe(panel);
    // Something new above the list, such as the transactions to approve, makes what holds them all taller.
    if (panel?.parentElement) observer.observe(panel.parentElement);
    return () => observer.disconnect();
  }, [register.isPending, empty, filtered]);

  const { hasNextPage, isFetchingNextPage, fetchNextPage, isPlaceholderData } = register;
  // A row's measured height stays with its transaction when one added or deleted above moves it.
  const getItemKey = useCallback((index: number) => rows[index]?.id ?? "more", [rows]);
  // The rule warns that React Compiler would skip this component, but the app doesn't use the compiler.
  // oxlint-disable-next-line react/incompatible-library
  const virtualizer = useWindowVirtualizer({
    count: rows.length + (hasNextPage ? 1 : 0),
    estimateSize: (index) => {
      const lines = rows[index]?.lines.length ?? 1;
      return (wide ? 29 : 58) + (lines > 1 ? lines * (wide ? 22 : 20) + 4 : 0);
    },
    getItemKey,
    overscan: 12,
    scrollMargin,
    rangeExtractor,
    // Clear of what stays at the top: an account's balances, and the columns' names.
    scrollPaddingStart: (accountId ? HEADER_HEIGHT : 0) + (wide ? 29 : 0),
  });

  // A nudged row scrolls back into view.
  const showEditing = useEffectEvent(() => {
    if (editingIndex >= 0) virtualizer.scrollToIndex(editingIndex, { align: "auto" });
  });
  useEffect(() => {
    if (nudge > 0) showEditing();
  }, [nudge]);

  const rowElement = (id: string | undefined) => (id === undefined ? null : document.getElementById(`register-${id}`));

  // A row that closes gives the focus back to its payee, unless something else has taken it.
  const wasEditing = useRef<string | null>(null);
  useEffect(() => {
    const closed = editing === null ? wasEditing.current : null;
    wasEditing.current = editing?.id ?? null;
    if (wide && closed !== null && document.activeElement === document.body) focusRow(rowElement(closed));
  }, [editing, wide]);

  const isOnBudget = (t: RegisterTransaction) => accountsById.get(t.accountId)?.onBudget ?? false;

  /** Whether a row has something to share: a budget account's own spending or income, while the plan shares with another. */
  const canShare = (t: RegisterTransaction) => pair !== null && nothingToShare(t, isOnBudget(t)) === null;

  /** Whether a row has a category to change: a budget account's own does, and a transfer between a budget and a tracking account. */
  const hasCategory = (t: RegisterTransaction) => {
    const onBudget = isOnBudget(t);
    return t.transferAccountId ? onBudget !== (accountsById.get(t.transferAccountId)?.onBudget ?? false) : onBudget;
  };

  const editRow = (t: RegisterTransaction, focus: Field, lineId?: string) =>
    editing && editor.dirty ? editor.hold() : editor.edit(t.id, focus, lineId);

  // A row can go while it has the focus: marked cleared while only those not cleared are shown, say. The one that
  // takes its place gets the focus, so the next key is for that.
  const place = useRef<{ id: string; index: number; scope: string } | null>(null);
  useEffect(() => {
    const at = place.current;
    if (!wide || !at || at.scope !== scope) return;
    const index = rows.findIndex((t) => t.id === at.id);
    if (index >= 0) at.index = index;
    else if (!editing && document.activeElement === document.body)
      focusRow(rowElement(rows[Math.min(at.index, rows.length - 1)]?.id));
  });

  /** Puts the focus on a ticked row, before the bar for them goes. The one last used stays rendered, however far away. */
  const focusTicked = () => {
    const ids = [focusedId ?? undefined, ...selected.map((t) => t.id)];
    focusRow(ids.map(rowElement).find((row) => row !== null));
  };

  // J moves down and K up, or the arrows, on from what waits to be approved and back to it (`ToApprove`).
  // C changes the category of the row in focus, S shares it, and L marks it cleared or not. Escape unticks every row.
  useShortcuts(wide && rows.length > 0 && !editor.opening, (key, event) => {
    if (key === "escape") {
      // While a row is being changed, Escape only puts that row back.
      if (selected.length === 0 || editing) return false;
      if (document.activeElement?.closest(".bulk-bar")) focusTicked();
      setSelection(NOTHING);
      return true;
    }
    const focused = focusedIn("register");
    const move = moveOf(key, focused !== null);
    if (move === null) {
      const t = rows.find((r) => r.id === focused);
      if (!t || readOnly || event.repeat) return false;
      if (key === "c" && hasCategory(t)) editRow(t, "category");
      else if (key === "s" && pair !== null) {
        const refusal = shareRefusal(t, isOnBudget(t));
        if (refusal !== null) showToast({ message: refusal });
        else share(t, transactionSharedState(t.lines) === null);
      } else if (key === "l" && t.cleared !== "reconciled") {
        // One key shouldn't take off a reconciled mark: pressed again, it would only be cleared.
        setCleared(t, t.cleared === "uncleared");
      } else return false;
      return true;
    }
    const waitingRows = rowsOf("approve");
    if (focused === null) return waitingRows.length === 0 && focusRow(rowElement(rows[0]?.id));
    const index = rows.findIndex((t) => t.id === focused);
    if (index === 0 && move === -1) focusRow(waitingRows.at(-1));
    else focusRow(rowElement(rows[index + move]?.id));
    return true;
  });

  const items = virtualizer.getVirtualItems();
  const lastIndex = items.at(-1)?.index ?? -1;

  useEffect(() => {
    if (lastIndex >= rows.length - 1 && hasNextPage && !isFetchingNextPage && !isPlaceholderData) void fetchNextPage();
  }, [lastIndex, rows.length, hasNextPage, isFetchingNextPage, fetchNextPage, isPlaceholderData]);

  const failed = register.isError && (
    <>
      <p className="text-negative">{register.error.message}</p>
      <Button className="mt-3" onPress={() => void register.refetch()}>
        Try again
      </Button>
    </>
  );
  // The row for adding stays put, with what's typed in it, while the list under it loads, fails or is empty.
  if (!addRow && register.isPending) return <LoadingPanel className="h-[420px]" />;
  if (!addRow && failed) return <Panel>{failed}</Panel>;
  const listed = isPlaceholderData ? null : (register.data?.pages[0]?.total ?? null);
  const results = filtered && register.data && (
    <Results
      total={listed === null || aboveTotal === null ? null : listed + aboveTotal}
      toApprove={Math.max(0, (waiting.data?.total ?? 0) - (aboveTotal ?? 0))}
      onClear={onClear}
    />
  );
  // While the next search loads, the last one's empty result isn't an answer yet.
  if (!addRow && empty && (filtered || isPlaceholderData)) return results || <LoadingPanel className="h-[420px]" />;
  if (!addRow && empty) {
    // Transactions to approve are above; once approved, they move down here.
    if ((waiting.data?.transactions.length ?? 0) > 0) return null;
    if (noAccounts)
      return (
        <Panel>
          <h2 className="font-display text-subtitle font-bold">No accounts yet</h2>
          <p className="mt-1 text-slate">Transactions go in an account, so add one first.</p>
          <Button saves variant="primary" className="mt-3" onPress={onAddAccount}>
            Add an account
          </Button>
        </Panel>
      );
    return (
      <Panel>
        <h2 className="font-display text-subtitle font-bold">No transactions yet</h2>
        {canAdd && wide && (
          <Button saves className="mt-3" onPress={onAdd}>
            Add a transaction
          </Button>
        )}
        {canAdd && !wide && <p className="mt-1 text-slate">Tap Add below to enter one.</p>}
      </Panel>
    );
  }

  const categoryName = (id: string) => categoriesById.get(id)?.name ?? "A deleted category";
  const openDetails = (t: RegisterTransaction) => onOpen({ draft: draftFrom(t, currency), transaction: t });
  return (
    <>
      {results}
      <Panel
        aria-label="Transactions"
        aria-busy={old || register.isPending || undefined}
        className="pt-0.5 pb-1.5 max-sm:overflow-clip"
      >
        {wide && !readOnly && !empty && <RegisterKeys sharing={pair !== null} />}
        {/* The columns' names stay at the top while the rows scroll under them. */}
        <div
          className={cx(
            "z-10 bg-chalk sm:sticky sm:border-b sm:border-rule sm:pl-7",
            // An account's balances stay above them.
            accountId ? underHeader : "top-[var(--status-bar,env(safe-area-inset-top))]",
          )}
        >
          {wide && !empty && (
            <RowCheck
              label="Select every transaction shown"
              className="h-7"
              checked={selected.length > 0 && selected.length === Math.min(rows.length, SELECT_LIMIT)}
              partly={selected.length > 0}
              onChange={(on) =>
                setSelection(
                  on ? { ids: new Set(rows.slice(0, SELECT_LIMIT).map((t) => t.id)), anchor: null } : NOTHING,
                )
              }
            />
          )}
          <ColumnNames className={grid}>
            <ColumnName resizes={table}>Date</ColumnName>
            {!accountId && (
              <ColumnName resizes={table} className="hidden roomy:block">
                Account
              </ColumnName>
            )}
            <ColumnName resizes={table}>Payee</ColumnName>
            <ColumnName resizes={table}>Category</ColumnName>
            <ColumnName resizes={table} className="hidden roomy:block">
              Memo
            </ColumnName>
            <ColumnName className="text-right">Amount</ColumnName>
            <ColumnName className="text-right">Cleared</ColumnName>
          </ColumnNames>
        </div>
        {addRow && <div className={cx("py-1 pl-7", !empty && "border-b border-rule")}>{addRow}</div>}
        {failed ? (
          <div className="py-3">{failed}</div>
        ) : (
          !empty && (
            <Dims old={old}>
              <ul ref={listRef} className="relative" style={{ height: virtualizer.getTotalSize() }}>
                {items.map((item) => {
                  const t = rows[item.index];
                  if (!t) {
                    return (
                      <li
                        key="more"
                        data-index={item.index}
                        ref={virtualizer.measureElement}
                        className="absolute inset-x-0 top-0 border-t border-rule"
                        style={{ transform: `translateY(${item.start - virtualizer.options.scrollMargin}px)` }}
                      >
                        <p className="py-3 text-small text-slate">Loading earlier transactions</p>
                      </li>
                    );
                  }
                  const account = accountsById.get(t.accountId);
                  const labels = rowLabels(
                    t,
                    (id) => accountsById.get(id)?.name ?? "another account",
                    categoryName,
                    (id) => accountsById.get(id)?.onBudget ?? true,
                    (id) => categoriesById.get(id)?.role === "income",
                  );
                  const date = dayLabel(t.date, today);
                  const cleared = (
                    <ClearedToggle
                      className="max-sm:size-11"
                      cleared={t.cleared}
                      description={`${labels.payee}, ${date}`}
                      onChange={(value) => setCleared(t, value)}
                    />
                  );
                  const shared = canShare(t) ? (
                    <SharedMarker
                      state={transactionSharedState(t.lines)}
                      description={`${labels.payee}, ${date}`}
                      onToggle={(on) => share(t, on)}
                    />
                  ) : null;
                  const open = () => openDetails(t);
                  const rowProps = {
                    t,
                    labels,
                    grid,
                    date,
                    showAccount: !accountId,
                    accountName: account?.name,
                    cleared,
                    shared,
                  };
                  return (
                    <li
                      key={t.id}
                      id={`register-${t.id}`}
                      data-register={t.id}
                      data-index={item.index}
                      ref={virtualizer.measureElement}
                      onContextMenu={
                        readOnly || editing?.id === t.id ? undefined : onRightClick((at) => setMenu({ id: t.id, at }))
                      }
                      onFocus={() => {
                        setFocusedId(t.id);
                        place.current = { id: t.id, index: item.index, scope };
                      }}
                      // Not called when the row goes while it has the focus, which is when `place` is needed.
                      onBlur={() => (place.current = null)}
                      className={cx(
                        "absolute inset-x-0 top-0 sm:pl-7",
                        item.index > 0 && "border-t border-rule",
                        selection.ids.has(t.id) && "bg-raised/60",
                        // The mark goes left of the tick box.
                        wide &&
                          editing?.id !== t.id &&
                          "focus-within:bg-raised focus-within:shadow-[-4px_0_0_var(--color-raised),-7px_0_0_var(--color-marigold)]",
                        // Clear of what stays at the top, and of the bar for the ticked rows at the bottom.
                        accountId
                          ? "scroll-mt-[calc(var(--status-bar,env(safe-area-inset-top))+78px)]"
                          : "scroll-mt-[calc(var(--status-bar,env(safe-area-inset-top))+30px)]",
                        selected.length > 0 && "scroll-mb-20",
                      )}
                      style={{ transform: `translateY(${item.start - virtualizer.options.scrollMargin}px)` }}
                    >
                      {wide && editing?.id !== t.id && (
                        <RowCheck
                          label={`Select ${labels.payee}, ${date}`}
                          className="h-7"
                          checked={selection.ids.has(t.id)}
                          onChange={(on, shift) =>
                            setSelection((current: Selection) =>
                              toggled(
                                current,
                                rows.map((r) => r.id),
                                t.id,
                                on,
                                shift,
                              ),
                            )
                          }
                        />
                      )}
                      {!wide ? (
                        <SwipeRow
                          disabled={readOnly}
                          className="-mx-[18px]"
                          surface="bg-chalk"
                          right={
                            t.cleared === "uncleared"
                              ? { label: "Cleared", tone: "approve", onSwipe: () => setCleared(t, true) }
                              : { label: "Not cleared", tone: "plain", onSwipe: () => setCleared(t, false) }
                          }
                          left={{ label: "Details", tone: "plain", onSwipe: open }}
                        >
                          <PhoneRow {...rowProps} onOpen={open} />
                        </SwipeRow>
                      ) : editing?.id === t.id ? (
                        <EditRow
                          planId={planId}
                          t={t}
                          labels={labels}
                          grid={grid}
                          showAccount={!accountId}
                          accounts={accounts}
                          groups={groups}
                          focus={editing.focus}
                          focusLine={editing.lineId}
                          cleared={cleared}
                          onDone={editor.done}
                          onDirty={editor.setDirty}
                          nudge={nudge}
                          onHeld={editor.hold}
                          onSaved={onSaved}
                          onMore={(draft, changed) => {
                            editor.done();
                            onOpen({ draft, changed, transaction: t });
                          }}
                        />
                      ) : (
                        <Row {...rowProps} onEdit={(focus, lineId) => editRow(t, focus, lineId)} />
                      )}
                    </li>
                  );
                })}
              </ul>
            </Dims>
          )
        )}
      </Panel>
      {menu && menuRow && !menuForSelected && (
        <TransactionMenu
          planId={planId}
          t={menuRow}
          at={menu.at}
          label={`${menuRow.payee ?? "Transaction"}, ${dayLabel(menuRow.date, today)}`}
          onClose={() => setMenu(null)}
          onEdit={wide ? () => editRow(menuRow, menuRow.transferAccountId ? "date" : "payee") : undefined}
          onDetails={() => openDetails(menuRow)}
          onCategory={wide && hasCategory(menuRow) ? () => editRow(menuRow, "category") : undefined}
          clears
          shares={canShare(menuRow)}
          onSaved={onSaved}
        />
      )}
      {wide && selected.length > 0 && (
        <>
          <BulkBar
            planId={planId}
            selected={selected}
            groups={groups}
            sharing={pair !== null}
            menu={menu && menuForSelected ? { at: menu.at, onClose: () => setMenu(null) } : null}
            onClear={() => setSelection(NOTHING)}
            onLeave={focusTicked}
          />
          {/* Room to scroll the last rows clear of the bar. */}
          <div aria-hidden="true" className="h-16" />
        </>
      )}
    </>
  );
}

/** The keys that work on the register's rows, listed when asked for, as in what waits to be approved. */
function RegisterKeys({ sharing }: { sharing: boolean }) {
  const [shown, setShown] = useState(false);
  const id = useId();
  return (
    <div className="flex min-h-8 items-center justify-end gap-3">
      {shown && (
        <p id={id} className="flex min-w-0 flex-1 flex-wrap items-center gap-x-3 gap-y-1 py-1 text-small text-slate">
          <span className="sr-only">Shortcuts: </span>
          <Key keys={["J", "K"]}>move</Key>
          <Key keys={["Enter"]}>change</Key>
          <Key keys={["C"]}>category</Key>
          {sharing && <Key keys={["S"]}>share</Key>}
          <Key keys={["L"]}>cleared</Key>
          <Key keys={undoKeys()}>undo</Key>
        </p>
      )}
      <Button
        variant="quiet"
        size="small"
        className="flex-none font-normal! text-slate!"
        aria-expanded={shown}
        aria-controls={shown ? id : undefined}
        onPress={() => setShown(!shown)}
      >
        {shown ? "Hide shortcuts" : "Shortcuts"}
      </Button>
    </div>
  );
}

/** A row's tick box in the gutter left of the columns. Shift-click ticks every row since the last one. */
function RowCheck({
  label,
  checked,
  partly = false,
  onChange,
  className,
}: {
  label: string;
  checked: boolean;
  partly?: boolean;
  onChange: (on: boolean, shift: boolean) => void;
  className: string;
}) {
  const readOnly = useReadOnly();
  return (
    <label className={cx("absolute top-0 -left-2 grid w-8 place-items-center", className)}>
      <input
        type="checkbox"
        aria-label={label}
        disabled={readOnly}
        checked={checked}
        ref={(input) => {
          if (input) input.indeterminate = partly && !checked;
        }}
        onChange={(e) => onChange(e.target.checked, (e.nativeEvent as MouseEvent).shiftKey)}
        className="size-3.5 accent-ink outline-none focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-focus"
      />
    </label>
  );
}

/** How many transactions match, those to approve above included when they do, what the search didn't look at, and the way back to the whole register. */
function Results({ total, toApprove, onClear }: { total: number | null; toApprove: number; onClear: () => void }) {
  const found =
    total === null
      ? "Searching"
      : total === 0
        ? "No transactions match."
        : total === 1
          ? "1 transaction matches."
          : `${total.toLocaleString("en-CA")} transactions match.`;
  const left =
    toApprove === 0
      ? ""
      : toApprove === 1
        ? " 1 transaction to approve isn't included."
        : ` ${toApprove} transactions to approve aren't included.`;
  return (
    <div className="flex flex-wrap items-center gap-x-1 sm:-my-1.5">
      <p role="status" className="text-slate">
        {found}
        {total !== null && left}
      </p>
      <Button variant="quiet" size="small" className="underline" onPress={onClear}>
        Clear
      </Button>
    </div>
  );
}

interface RowProps {
  t: RegisterTransaction;
  labels: RowLabels;
  grid: string;
  date: string;
  showAccount: boolean;
  accountName: string | undefined;
  cleared: ReactNode;
  /** The shared marker, when the transaction can be shared. */
  shared: ReactNode;
}

function categoryText(labels: RowLabels) {
  return labels.category.kind === "name"
    ? labels.category.text
    : labels.category.kind === "needs"
      ? "Needs a category"
      : "";
}

/**
 * A row on a wider screen. Clicking a cell changes the row in place with the cursor in that cell.
 * The payee is the row's button for the keyboard; the cleared toggle works on its own.
 */
function Row({
  t,
  labels,
  grid,
  date,
  showAccount,
  accountName,
  cleared,
  shared,
  onEdit,
}: RowProps & { onEdit: (focus: Field, lineId?: string) => void }) {
  const cell = (focus: Field) => ({ onClick: () => onEdit(focus) });
  return (
    // The highlight starts a little before the text, clear of the tick box.
    <div className="group -ml-2 rounded-tab pl-2 hover:bg-raised/50">
      <div className={cx("grid min-h-7 items-center gap-x-2.5", grid)}>
        <span {...cell("date")} {...clipped()} className="tabular self-stretch content-center truncate text-slate">
          {date}
        </span>
        {showAccount && (
          <span
            {...cell("payee")}
            {...clipped()}
            className="hidden self-stretch content-center truncate text-slate roomy:block"
          >
            {accountName}
          </span>
        )}
        <span className="min-w-0">
          <span className="flex min-w-0 items-center gap-2">
            <button
              type="button"
              {...clipped()}
              onClick={() => onEdit(t.transferAccountId ? "date" : "payee")}
              aria-label={`Change ${labels.payee}, ${date}`}
              className={cx(
                "-mx-1 min-w-0 cursor-default truncate rounded-tab px-1 text-left font-medium outline-none focus-visible:outline-2 focus-visible:outline-offset-0 focus-visible:outline-focus",
                t.transferAccountId && "text-slate",
              )}
            >
              {labels.payee}
            </button>
            {t.status === "pending" && (
              <span className="flex-none rounded-tab bg-nav px-1.5 text-small font-semibold">Pending</span>
            )}
          </span>
          {showAccount && (
            <span {...clipped()} className="block truncate pb-1 text-small text-slate roomy:hidden">
              {accountName}
            </span>
          )}
        </span>
        <span {...cell("category")} className="flex min-w-0 items-center gap-2 self-stretch">
          {labels.category.kind === "needs" ? (
            <span
              {...clipped()}
              className="block truncate rounded-tab bg-needs px-2 py-0.5 text-small font-semibold whitespace-nowrap text-needs-text"
            >
              Needs a category
            </span>
          ) : (
            <span {...clipped()} className="min-w-0 truncate text-slate">
              {categoryText(labels)}
            </span>
          )}
          {shared}
        </span>
        <span
          {...cell("memo")}
          {...clipped()}
          className="hidden self-stretch content-center truncate text-slate roomy:block"
        >
          {t.memo}
        </span>
        <span {...cell("amount")} {...clipped()} className="self-stretch content-center truncate text-right">
          <Money amount={cents(t.amount)} tone="flow" className="font-semibold" />
        </span>
        <span className="justify-self-end">{cleared}</span>
      </div>
      {labels.lines && (
        <SplitRows lines={labels.lines} payee={labels.payee} grid={grid} showAccount={showAccount} onEdit={onEdit} />
      )}
    </div>
  );
}

/** A row on a phone, with the cleared toggle at the end. A swipe right also switches cleared. */
function PhoneRow({ t, labels, date, showAccount, accountName, cleared, onOpen }: RowProps & { onOpen: () => void }) {
  return (
    <div className="flex items-center">
      <PhoneRowText
        t={t}
        labels={labels}
        date={date}
        accountName={showAccount ? accountName : null}
        pressed="active:bg-nav"
        onOpen={onOpen}
      />
      <span className="-mr-3 flex-none">{cleared}</span>
    </div>
  );
}
