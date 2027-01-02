/**
 * Transactions to approve, pinned above the register (product plan §5.2, D30): each with its suggested
 * category and, when it looks like one side of a transfer, the other side. A row is changed in place
 * like a register row; Enter saves the changes and approves it. Above them, the note about pending
 * transactions the bank removed (§4.6).
 *
 * On a wider screen one key does each thing to the row that has the focus: J moves down and K up (on into the register), A approves (or goes to
 * the category when one is needed), C changes the category, S shares, T accepts the suggested transfer, M matches the one it may be.
 */
import { useInfiniteQuery } from "@tanstack/react-query";
import { plural } from "../../domain/words";
import { errorMessage } from "../lib/errorMessage";
import { useCurrency } from "../lib/planSettings";
import { type ReactNode, useEffect, useEffectEvent, useId, useRef, useState } from "react";
import { dayLabel } from "../../domain/dates";
import { cents } from "../../domain/money";
import {
  type ApprovalItem,
  approvalsQuery,
  categoryFor,
  isReady,
  readyToApprove,
  useApprovalWrites,
  useApprovingAll,
  type VanishedItem,
} from "../lib/approvals";
import type { AccountSummary } from "../lib/plan";
import { useBulkEdit } from "../lib/reconcile";
import type { CategoryGroup } from "../lib/register";
import { useShortcuts } from "../lib/shortcuts";
import { showToast } from "../lib/toast";
import { undoKeys } from "../lib/undoKey";
import { Button } from "../ui/Button";
import { SharedMarker } from "../ui/SharedMarker";
import { transactionSharedState, usePlanPair, useShareLines } from "../lib/sharing";
import { useReadOnly } from "../lib/connection";
import type { OpenTransaction } from "./Register";
import { nothingToShare, sharedLineIds, shareRefusal } from "./selection";
import { TransactionMenu } from "./TransactionMenu";
import { type MenuPoint, onRightClick } from "../ui/Menu";
import { Key } from "../ui/Key";
import { clipped } from "../ui/clipped";
import { cx } from "../ui/cx";
import { Money } from "../ui/Money";
import { Panel, rowRule } from "../ui/Panel";
import { SwipeRow } from "../ui/SwipeRow";
import { Check } from "../ui/icons";
import { CategorySheet } from "./CategorySheet";
import { SplitRows } from "./SplitRows";
import { EditRow, type Field } from "./EditRow";
import { PhoneRowText } from "./PhoneRowText";
import { columns, focusedIn, focusRow, moveOf, type RowEditing, rowsOf, useWide } from "./rows";
import { draftFrom, type RowLabels, rowLabels } from "./transactionForm";

interface ToApproveProps {
  planId: string;
  accountId: string | undefined;
  /** Only those that still need a category, above a register filtered to them. */
  needsCategory: boolean;
  accounts: AccountSummary[];
  groups: CategoryGroup[];
  today: string;
  /** The row being changed in place, shared with the register below. */
  editor: RowEditing;
  /** Opens the dialog for a transaction, for moving it to another account, or deleting it. */
  onOpen: (open: OpenTransaction) => void;
}

const SWIPED_KEY = "allot-swiped";
function hasSwiped() {
  try {
    return localStorage.getItem(SWIPED_KEY) !== null;
  } catch {
    return false;
  }
}

const focusTransaction = (id: string | undefined) =>
  focusRow(id === undefined ? null : document.getElementById(`approve-${id}`));

export function ToApprove({
  planId,
  accountId,
  needsCategory,
  accounts,
  groups,
  today,
  editor,
  onOpen,
}: ToApproveProps) {
  const currency = useCurrency();
  const view = useInfiniteQuery(approvalsQuery(planId, accountId, needsCategory));
  const writes = useApprovalWrites(planId);
  const approvingAll = useApprovingAll(planId);
  const wide = useWide();
  const readOnly = useReadOnly();
  const pair = usePlanPair(planId);
  const shareLines = useShareLines(planId).now;
  const { editing, nudge } = editor;
  const [swiped, setSwiped] = useState(hasSwiped);
  const [showKeys, setShowKeys] = useState(false);
  /** On a phone: the transaction a category is being chosen for, and the one chosen so far. */
  const [categorising, setCategorising] = useState<{ t: ApprovalItem; categoryId: string | null } | null>(null);
  /** The row that was right-clicked, and where. */
  const [menu, setMenu] = useState<{ id: string; at: MenuPoint } | null>(null);
  const bulk = useBulkEdit(planId);
  const keysId = useId();

  // A nudged row in this list scrolls back into view.
  const showEditing = useEffectEvent(() => {
    if (editing) document.getElementById(`approve-${editing.id}`)?.scrollIntoView({ block: "nearest" });
  });
  useEffect(() => {
    if (nudge > 0) showEditing();
  }, [nudge]);

  const items = view.data?.transactions ?? [];
  const vanished = view.data?.vanished ?? [];
  const { hasNextPage, isFetching, isFetchNextPageError, fetchNextPage } = view;
  const menuRow = items.find((t) => t.id === menu?.id);
  const accountsById = new Map(accounts.map((a) => [a.id, a]));
  const accountName = (id: string) => accountsById.get(id)?.name ?? "another account";
  const categoriesById = new Map(groups.flatMap((g) => g.categories.map((c) => [c.id, c])));
  const categoryName = (id: string) => categoriesById.get(id)?.name ?? "A deleted category";
  const ready = readyToApprove(items);
  /** With only one ready, its own button is the main one, and there's no button for them all. */
  const only = ready.length === 1 ? ready[0]?.id : undefined;
  const total = view.data?.total ?? items.length;
  const grid = accountId ? columns.approveOne : columns.approveAll;

  /** Every row has one: a square with a sign on a phone, which leaves the row two lines, and its word on a wider screen. */
  const buttonShape = wide ? "min-h-6! px-2! py-0!" : "size-11 flex-none px-0!";
  // Its focus ring is close around it, clear of the next row's button.
  const rowButton = { variant: "secondary", className: cx(buttonShape, "focus-visible:outline-offset-0") } as const;
  // Around this one it would blend into the button, so it's inside, in the colour of the text.
  const mainButton = {
    variant: "primary",
    className: cx(buttonShape, "focus-visible:-outline-offset-4 focus-visible:outline-on-ink"),
  } as const;

  /** Approves one; `saved` when its category was saved with other changes just before. */
  const approveOne = (t: ApprovalItem, categoryId = categoryFor(t), saved = false) => {
    writes.approve({ transactionId: t.id, categoryId: t.needsCategory && !saved ? categoryId : undefined });
  };

  /** Gives one its category and leaves it waiting to be approved. */
  const saveCategory = (t: ApprovalItem, categoryId: string) => {
    bulk
      .run({ transactionIds: [t.id], change: { kind: "categorise", categoryId } })
      .catch((error: unknown) => showToast({ message: errorMessage(error), tone: "error" }));
  };

  /** Does something with the category chosen in the sheet, which closes. */
  const withChosen = (act: (t: ApprovalItem, categoryId: string) => void) => () => {
    if (categorising?.categoryId) act(categorising.t, categorising.categoryId);
    setCategorising(null);
  };

  /** The details in the dialog, from a phone's row or the menu, with the suggested category filled in, ready to approve from there. */
  const openToApprove = (t: ApprovalItem) => {
    const draft = draftFrom(t, currency);
    const suggested = categoryFor(t);
    onOpen({
      draft: suggested ? { ...draft, categoryId: suggested } : draft,
      transaction: t,
      onApprove: (categoryId, saved) => approveOne(t, categoryId, saved),
    });
  };

  /** On a phone, choosing a category is all most need. A split's lines are in the details. */
  const categorise = (t: ApprovalItem) =>
    t.lines.length === 1 ? setCategorising({ t, categoryId: null }) : openToApprove(t);

  /** The hint about swiping goes once someone has swiped on this device. */
  const noteSwipe = () => {
    setSwiped(true);
    try {
      localStorage.setItem(SWIPED_KEY, "1");
    } catch {
      // Without storage the hint comes back next time.
    }
  };

  const isOnBudget = (t: ApprovalItem) => accountsById.get(t.accountId)?.onBudget ?? false;

  /** Whether a row has something to share: a budget account's own spending or income, while the plan shares with another. */
  const canShare = (t: ApprovalItem) => pair !== null && nothingToShare(t, isOnBudget(t)) === null;

  const editRow = (t: ApprovalItem, focus: Field, lineId?: string) => {
    if (editing && editor.dirty) editor.hold();
    else editor.edit(t.id, focus, lineId);
  };

  /** Where the focus is in the list, to put it back when its row closes or goes. */
  const place = useRef<{ id: string; index: number } | null>(null);
  const wasEditing = useRef<string | null>(null);
  useEffect(() => {
    const closed = wasEditing.current !== null && editing === null ? wasEditing.current : null;
    wasEditing.current = editing?.id ?? null;
    const at = place.current;
    if (!wide || !at) return;
    const index = items.findIndex((t) => t.id === at.id);
    if (index >= 0) at.index = index;
    if (editing || document.activeElement !== document.body) return;
    // The row that took the place of one that was approved, or the row that was just changed.
    if (index < 0) focusTransaction(items[Math.min(at.index, items.length - 1)]?.id);
    else if (closed === at.id) focusTransaction(at.id);
  });

  useShortcuts(wide && items.length > 0 && !editor.opening, (key, event) => {
    // The register has its own.
    if (focusedIn("register") !== null) return false;
    const focused = focusedIn("approve");
    const index = items.findIndex((t) => t.id === focused);
    const t = items[index];
    const move = moveOf(key, t !== undefined);
    if (move !== null) {
      // Down from the last one goes on into the register, once there are no more to load.
      if (t && move === 1 && index === items.length - 1) {
        if (!hasNextPage || isFetchNextPageError) focusRow(rowsOf("register")[0]);
      } else focusTransaction(items[t ? Math.max(0, index + move) : 0]?.id);
      return true;
    }
    // Held down, the rest would run through the list.
    if (!t || readOnly || event.repeat) return false;
    /** Leaves the row before it goes, so the key pressed again is for the next one. */
    const leave = () => {
      const next = items[index + 1] ?? items[index - 1];
      if (next) focusTransaction(next.id);
      else (document.activeElement as HTMLElement | null)?.blur();
    };
    if (key === "a" && isReady(t)) {
      leave();
      approveOne(t);
    } else if (key === "a" || (key === "c" && !t.transferAccountId)) {
      editRow(t, "category");
    } else if (key === "s" && pair !== null) {
      const refusal = shareRefusal(t, isOnBudget(t));
      const share = transactionSharedState(t.lines) === null;
      if (refusal !== null) showToast({ message: refusal });
      else shareLines(sharedLineIds(t, share), share);
    } else if (key === "t" && t.suggestedTransfer) {
      leave();
      writes.pair({ transactionId: t.id, otherTransactionId: t.suggestedTransfer.id, categoryId: categoryFor(t) });
    } else if (key === "m" && t.suggestedSame) {
      leave();
      writes.same({ transactionId: t.id, sameAsId: t.suggestedSame.id });
    } else return false;
    return true;
  });

  if (items.length === 0 && !hasNextPage && vanished.length === 0 && !categorising) return null;

  return (
    <>
      {!wide && (
        <CategorySheet
          isOpen={categorising !== null}
          onClose={() => setCategorising(null)}
          title={categorising?.t.payee ?? "Choose a category"}
          about={
            categorising && (
              <>
                <Money amount={cents(categorising.t.amount)} tone="flow" className="font-semibold" />,{" "}
                {dayLabel(categorising.t.date, today)}
              </>
            )
          }
          groups={groups}
          value={categorising?.categoryId ?? null}
          onPick={(categoryId) => setCategorising((c) => c && { ...c, categoryId })}
          actions={
            <>
              <Button
                saves
                isDisabled={!categorising?.categoryId}
                className="min-h-12 flex-1"
                onPress={withChosen(saveCategory)}
              >
                Save
              </Button>
              <Button
                saves
                variant="primary"
                isDisabled={!categorising?.categoryId}
                className="min-h-12 flex-2"
                onPress={withChosen(approveOne)}
              >
                Save and approve
              </Button>
            </>
          }
        />
      )}
      {vanished.length > 0 && (
        <VanishedNote
          vanished={vanished}
          showAccount={!accountId}
          accountName={accountName}
          today={today}
          onDismiss={() => writes.dismiss(vanished.map((v) => v.id))}
        />
      )}
      {menu && menuRow && (
        <TransactionMenu
          planId={planId}
          t={menuRow}
          at={menu.at}
          label={`${menuRow.payee ?? "Transaction"}, ${dayLabel(menuRow.date, today)}`}
          onClose={() => setMenu(null)}
          onApprove={isReady(menuRow) ? () => approveOne(menuRow) : undefined}
          onEdit={wide ? () => editRow(menuRow, menuRow.transferAccountId ? "date" : "payee") : undefined}
          onDetails={() => openToApprove(menuRow)}
          onCategory={wide && !menuRow.transferAccountId ? () => editRow(menuRow, "category") : undefined}
          shares={canShare(menuRow)}
        />
      )}
      {(items.length > 0 || hasNextPage) && (
        <Panel tone="approve" aria-label="To approve" className="overflow-hidden pt-1.5 pb-1.5">
          <div className="flex min-h-11 flex-wrap items-center justify-between gap-x-3 gap-y-1.5 max-sm:py-1.5 sm:min-h-8">
            <div className="flex min-w-[160px] flex-1 flex-wrap items-baseline gap-x-3">
              <h2 className="font-display text-subtitle font-bold">
                {plural(total, "transaction", "transactions")} to approve
              </h2>
            </div>
            {wide && !readOnly && showKeys && (
              // On a line of their own until there's room beside the heading and the button.
              <p
                id={keysId}
                className="order-last flex basis-full flex-wrap items-center gap-x-3 gap-y-1 pb-1.5 text-small text-slate roomy:order-none roomy:basis-auto roomy:pb-0"
              >
                <span className="sr-only">Shortcuts: </span>
                <Key keys={["J", "K"]}>move</Key>
                <Key keys={["A"]}>approve</Key>
                <Key keys={["C"]}>category</Key>
                {pair !== null && <Key keys={["S"]}>share</Key>}
                {items.some((t) => t.suggestedTransfer) && <Key keys={["T"]}>transfer</Key>}
                {items.some((t) => t.suggestedSame) && <Key keys={["M"]}>same one</Key>}
                <Key keys={undoKeys()}>undo</Key>
              </p>
            )}
            {wide && !readOnly && (
              <Button
                variant="quiet"
                size="small"
                className="font-normal! text-slate!"
                aria-expanded={showKeys}
                aria-controls={showKeys ? keysId : undefined}
                onPress={() => setShowKeys(!showKeys)}
              >
                {showKeys ? "Hide shortcuts" : "Shortcuts"}
              </Button>
            )}
            {(ready.length > 1 || approvingAll) && (
              <Button
                saves
                variant="primary"
                size="small"
                isDisabled={approvingAll}
                onPress={() => writes.approveAll(ready)}
              >
                {approvingAll ? (
                  "Approving…"
                ) : (
                  // On a phone it's beside the heading, which says of what.
                  <span>
                    Approve {ready.length}
                    <span className="max-sm:sr-only"> transactions</span>
                  </span>
                )}
              </Button>
            )}
          </div>
          {!wide && !swiped && <p className="mb-1 text-small text-slate">Swipe right to approve, left for details.</p>}
          <ul>
            {items.map((t) => {
              const account = accountsById.get(t.accountId);
              const labels = rowLabels(
                t,
                accountName,
                categoryName,
                (id) => accountsById.get(id)?.onBudget ?? true,
                (id) => categoriesById.get(id)?.role === "income",
              );
              const date = dayLabel(t.date, today);
              const partner = t.suggestedTransfer;
              const shared = canShare(t) ? (
                <SharedMarker
                  state={transactionSharedState(t.lines)}
                  description={`${labels.payee}, ${date}`}
                  usual={t.suggestedShared}
                  onToggle={(on) => shareLines(sharedLineIds(t, on), on)}
                />
              ) : null;
              // Without a category, the button goes to choosing one instead.
              const approve = !isReady(t) ? (
                <Button
                  saves
                  {...rowButton}
                  size="small"
                  onPress={() => (wide ? editRow(t, "category") : categorise(t))}
                  aria-label={`Categorize ${labels.payee}, ${date}`}
                >
                  {wide ? "Categorize" : <TagIcon />}
                </Button>
              ) : (
                <Button
                  saves
                  {...(t.id === only ? mainButton : rowButton)}
                  size="small"
                  onPress={() => approveOne(t)}
                  aria-label={`Approve ${labels.payee}, ${date}`}
                >
                  {wide ? "Approve" : <Check className="size-5" />}
                </Button>
              );
              const same = t.suggestedSame;
              const suggestion = same ? (
                <Suggestion
                  grid={wide ? grid : null}
                  action="Same transaction"
                  onAccept={() => writes.same({ transactionId: t.id, sameAsId: same.id })}
                >
                  This may already be in {accountName(t.accountId)}, as {same.payee ?? "one with no payee"} on{" "}
                  {dayLabel(same.date, today)}. Approve it only if it's a different transaction.
                </Suggestion>
              ) : (
                (partner && (
                  <TransferSuggestion
                    grid={wide ? grid : null}
                    partner={partner}
                    accountName={accountName}
                    today={today}
                    onPair={() =>
                      writes.pair({ transactionId: t.id, otherTransactionId: partner.id, categoryId: categoryFor(t) })
                    }
                  />
                )) ||
                // On a wider screen the row's own marker says so.
                (!wide && t.suggestedShared && canShare(t) && (
                  <Suggestion grid={null} action="Share" onAccept={() => shareLines(sharedLineIds(t, true), true)}>
                    Usually shared.
                  </Suggestion>
                ))
              );
              // The first swipe also puts the hint away.
              const swipe = (act: () => void) => () => {
                noteSwipe();
                act();
              };
              return (
                <li
                  key={t.id}
                  id={`approve-${t.id}`}
                  data-approve={t.id}
                  onContextMenu={
                    readOnly || editing?.id === t.id ? undefined : onRightClick((at) => setMenu({ id: t.id, at }))
                  }
                  onFocus={() => (place.current = { id: t.id, index: items.indexOf(t) })}
                  // Not called when the row goes while it has the focus, which is when `place` is needed.
                  onBlur={() => (place.current = null)}
                  className={cx(
                    "scroll-mb-2 sm:pl-7",
                    accountId ? "scroll-mt-[calc(var(--status-bar,env(safe-area-inset-top))+56px)]" : "scroll-mt-2",
                    rowRule("approve"),
                    wide &&
                      editing?.id !== t.id &&
                      "focus-within:bg-approve-rule focus-within:shadow-[inset_3px_0_0_var(--color-marigold)]",
                  )}
                >
                  {!wide ? (
                    <SwipeRow
                      disabled={readOnly}
                      className="-mx-[18px]"
                      right={
                        isReady(t)
                          ? { label: "Approve", tone: "approve", onSwipe: swipe(() => approveOne(t)) }
                          : { label: "Categorize", tone: "needs", onSwipe: swipe(() => categorise(t)) }
                      }
                      left={{ label: "Details", tone: "plain", onSwipe: swipe(() => openToApprove(t)) }}
                    >
                      <PhoneApproveRow
                        t={t}
                        labels={labels}
                        date={date}
                        showAccount={!accountId}
                        accountName={account?.name}
                        categoryName={categoryName}
                        approve={approve}
                        onOpen={() => openToApprove(t)}
                      />
                      {suggestion}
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
                      cleared={<span />}
                      start={
                        t.needsCategory && t.lines.length === 1 && t.suggestedCategoryId
                          ? { categoryId: t.suggestedCategoryId }
                          : undefined
                      }
                      onApprove={(categoryId, saved) => approveOne(t, categoryId, saved)}
                      onDone={editor.done}
                      onDirty={editor.setDirty}
                      nudge={nudge}
                      onHeld={editor.hold}
                      onMore={(draft, changed) => {
                        editor.done();
                        onOpen({
                          draft,
                          changed,
                          transaction: t,
                          onApprove: (categoryId, saved) => approveOne(t, categoryId, saved),
                        });
                      }}
                    />
                  ) : (
                    <ApproveRow
                      t={t}
                      labels={labels}
                      grid={grid}
                      date={date}
                      showAccount={!accountId}
                      accountName={account?.name}
                      categoryName={categoryName}
                      approve={approve}
                      shared={shared}
                      onEdit={(focus, lineId) => editRow(t, focus, lineId)}
                    />
                  )}
                  {wide && suggestion}
                </li>
              );
            })}
          </ul>
          {hasNextPage && (
            <LoadMore busy={isFetching} failed={isFetchNextPageError} onLoad={() => void fetchNextPage()} />
          )}
        </Panel>
      )}
    </>
  );
}

/** How far below the screen the end of the list may be when the next page is asked for. */
const LOAD_AHEAD = "600px";

/** The end of the loaded pages, which loads the next one as it comes near the screen. */
function LoadMore({ busy, failed, onLoad }: { busy: boolean; failed: boolean; onLoad: () => void }) {
  const ref = useRef<HTMLDivElement>(null);
  const load = useEffectEvent(onLoad);
  useEffect(() => {
    // Asking for a page while the list is read again would stop that. Watching starts over after each read, so a page
    // that leaves the end on the screen is followed by the next.
    if (busy || failed || !ref.current) return;
    const observer = new IntersectionObserver((seen) => seen.some((e) => e.isIntersecting) && load(), {
      rootMargin: `${LOAD_AHEAD} 0px`,
    });
    observer.observe(ref.current);
    return () => observer.disconnect();
  }, [busy, failed]);
  return (
    <div ref={ref} className={cx("flex min-h-11 items-center gap-3 text-small text-slate sm:pl-7", rowRule("approve"))}>
      {failed && !busy ? (
        <>
          <p>Earlier transactions couldn't be loaded.</p>
          <Button variant="quiet" size="small" onPress={onLoad}>
            Try again
          </Button>
        </>
      ) : (
        <p>Loading earlier transactions</p>
      )}
    </div>
  );
}

interface RowProps {
  t: ApprovalItem;
  labels: RowLabels;
  date: string;
  showAccount: boolean;
  accountName: string | undefined;
  categoryName: (id: string) => string;
  /** The row's Approve button, or Categorize when a category is needed first. */
  approve: ReactNode;
}

/** The category cell: the category, the suggested one, or that one is needed. */
function CategoryCell({ t, labels, categoryName }: Pick<RowProps, "t" | "labels" | "categoryName">) {
  if (labels.category.kind === "needs") {
    return t.suggestedCategoryId && t.lines.length === 1 ? (
      <span className="flex min-w-0 tight:flex-col roomy:items-baseline roomy:gap-1.5">
        <span {...clipped()} className="truncate">
          {categoryName(t.suggestedCategoryId)}
        </span>
        <span className="text-small text-slate">Suggested</span>
      </span>
    ) : (
      <span
        {...clipped()}
        className="block truncate rounded-tab bg-needs px-2 py-0.5 text-small font-semibold whitespace-nowrap text-needs-text"
      >
        Needs a category
      </span>
    );
  }
  return (
    <span {...clipped()} className="block truncate">
      {labels.category.kind === "name" ? labels.category.text : ""}
    </span>
  );
}

const lettersOf = (text: string) => text.toLowerCase().replace(/[^\p{L}\p{N}]/gu, "");

/** The bank's own text, under the payee when the payee's name isn't in it: "STARBUCKS 4553 VANCOUVER" says no more than Starbucks. */
function bankText(t: ApprovalItem) {
  return t.payeeRaw && !lettersOf(t.payeeRaw).includes(lettersOf(t.payee ?? "\0")) ? t.payeeRaw : null;
}

/**
 * A row on a wider screen, in the register's columns. Clicking a cell changes the row in place with
 * the cursor in that cell; the payee is the row's button for the keyboard.
 */
function ApproveRow({
  t,
  labels,
  grid,
  date,
  showAccount,
  accountName,
  categoryName,
  approve,
  shared,
  onEdit,
}: RowProps & { grid: string; shared: ReactNode; onEdit: (focus: Field, lineId?: string) => void }) {
  const cell = (focus: Field) => ({ onClick: () => onEdit(focus) });
  const raw = bankText(t);
  return (
    <div className="group">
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
        <span {...cell("payee")} className="flex min-w-0 flex-col justify-center self-stretch">
          <span className="flex min-w-0 items-center gap-2">
            <button
              type="button"
              {...clipped(t.payeeRaw ?? undefined)}
              onClick={(e) => {
                e.stopPropagation();
                onEdit(t.transferAccountId ? "date" : "payee");
              }}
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
          {raw && (
            <span {...clipped()} className={cx("truncate text-small text-slate", showAccount && "tight:hidden")}>
              {raw}
            </span>
          )}
          {showAccount && (
            <span {...clipped()} className="truncate pb-1 text-small text-slate roomy:hidden">
              {accountName}
            </span>
          )}
        </span>
        <span {...cell("category")} className="flex min-w-0 items-center gap-2 self-stretch">
          <span className="min-w-0">
            <CategoryCell t={t} labels={labels} categoryName={categoryName} />
          </span>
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
        <span className="justify-self-end">{approve}</span>
      </div>
      {labels.lines && (
        <SplitRows lines={labels.lines} payee={labels.payee} grid={grid} showAccount={showAccount} onEdit={onEdit} />
      )}
    </div>
  );
}

function TagIcon() {
  return (
    <svg aria-hidden="true" viewBox="0 0 16 16" className="size-5 text-needs-text">
      <path
        d="M2.5 3.5v4.2l6 6 5-5-6-6H3.5a1 1 0 0 0-1 1z"
        fill="none"
        stroke="currentColor"
        strokeWidth="1.8"
        strokeLinejoin="round"
      />
      <circle cx="5.6" cy="5.8" r="1" fill="currentColor" />
    </svg>
  );
}

/** A row on a phone, with the button that approves or categorizes at the end. A swipe right does the same. */
function PhoneApproveRow({
  t,
  labels,
  date,
  showAccount,
  accountName,
  categoryName,
  approve,
  onOpen,
}: RowProps & { onOpen: () => void }) {
  const suggested = t.suggestedCategoryId && t.lines.length === 1 ? categoryName(t.suggestedCategoryId) : null;
  return (
    <div className="flex items-center gap-2">
      <PhoneRowText
        t={t}
        labels={labels}
        date={date}
        accountName={showAccount ? accountName : null}
        suggested={suggested}
        pressed="active:bg-approve-rule"
        onOpen={onOpen}
      />
      {approve}
    </div>
  );
}

function TransferSuggestion({
  grid,
  partner,
  accountName,
  today,
  onPair,
}: {
  /** The row's columns, to start under the one after the date; null on a phone. */
  grid: string | null;
  partner: NonNullable<ApprovalItem["suggestedTransfer"]>;
  accountName: (id: string) => string;
  today: string;
  onPair: () => void;
}) {
  return (
    <Suggestion grid={grid} action="Make it a transfer" onAccept={onPair}>
      Looks like a transfer {partner.amount > 0 ? "to" : "from"} {accountName(partner.accountId)} on{" "}
      {dayLabel(partner.date, today)}
      {partner.waiting ? ", also waiting to be approved" : ""}.
    </Suggestion>
  );
}

/** A line under a row that says what it looks like, with a button that makes it so. */
function Suggestion({
  grid,
  action,
  onAccept,
  children,
}: {
  grid: string | null;
  action: string;
  onAccept: () => void;
  children: ReactNode;
}) {
  return (
    <div className={cx("mb-1 text-small", grid && cx("grid gap-x-2.5", grid))}>
      <div className="col-start-2 -col-end-1 flex flex-wrap items-center gap-x-3 gap-y-1">
        <span className="text-slate">{children}</span>
        <Button saves variant="quiet" size="small" onPress={onAccept}>
          {action}
        </Button>
      </div>
    </div>
  );
}

interface VanishedNoteProps {
  vanished: VanishedItem[];
  showAccount: boolean;
  accountName: (id: string) => string;
  today: string;
  onDismiss: () => void;
}

function VanishedNote({ vanished, showAccount, accountName, today, onDismiss }: VanishedNoteProps) {
  return (
    <Panel aria-label="Removed by the bank" className="pt-2.5 pb-2">
      <div className="flex flex-wrap items-start justify-between gap-3">
        <div className="min-w-0">
          <h2 className="font-display text-subtitle font-bold">
            The bank removed{" "}
            {vanished.length === 1 ? "a pending transaction" : `${vanished.length} pending transactions`}
          </h2>
          <p className="mt-1 text-small text-slate">
            {vanished.length === 1
              ? "It's removed here too, so it no longer counts."
              : "They're removed here too, so they no longer count."}
          </p>
        </div>
        <Button saves variant="quiet" size="small" onPress={onDismiss}>
          Dismiss
        </Button>
      </div>
      {/* The dates' column is as wide as the longest of them. */}
      <ul className="mt-2 grid grid-cols-[auto_minmax(0,1fr)_auto] gap-x-3">
        {vanished.map((v) => (
          <li key={v.id} className={cx("col-span-full grid grid-cols-subgrid items-center py-1.5", rowRule())}>
            <span className="tabular whitespace-nowrap text-slate">{dayLabel(v.date, today)}</span>
            <span {...clipped()} className="truncate">
              {v.payee ?? "No payee"}
              {showAccount && <span className="text-slate">, {accountName(v.accountId)}</span>}
            </span>
            <Money amount={cents(v.amount)} tone="flow" className="text-right font-semibold" />
          </li>
        ))}
      </ul>
    </Panel>
  );
}
