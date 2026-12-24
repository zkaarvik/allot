/**
 * Settle up (route /plans/$planId/settle, product plan §6.3), laid out like an account's register: who owes
 * whom stays at the top with what it's made of, then what waits to be shared, then what's on the tab. One open
 * tab shows at a time. Both plans see the same items, each from its own side, and can change any of them.
 */
import { useQuery } from "@tanstack/react-query";
import { Link, useNavigate } from "@tanstack/react-router";
import { type ReactNode, useMemo, useState } from "react";
import { Button as AriaButton } from "react-aria-components";
import { dayLabel } from "../../domain/dates";
import { cents } from "../../domain/money";
import { todayIn } from "../../domain/months";
import { DEFAULT_TAB_NAME } from "../../domain/tabs";
import { useWide } from "../accounts/rows";
import { usePageTitle } from "../lib/pageTitle";
import { useCurrency, usePlanSettings } from "../lib/planSettings";
import { type SettleItem, type SettleView, type SettleWrites, settleQuery, useSettleWrites } from "../lib/settle";
import { useToday } from "../lib/thisMonth";
import { Button } from "../ui/Button";
import { ColumnTotal } from "../ui/ColumnTotal";
import { clipped } from "../ui/clipped";
import { cx } from "../ui/cx";
import { AppDialog } from "../ui/Dialog";
import { ActionItem, ActionMenu } from "../ui/Menu";
import { Money } from "../ui/Money";
import { NameDialog } from "../ui/NameDialog";
import { Panel, rowRule } from "../ui/Panel";
import { headingClass, StickyHeader } from "../ui/StickyHeader";
import { CategoryTable } from "./CategoryTable";
import { ItemForm } from "./ItemForm";
import { ItemList } from "./ItemList";
import { SettleDialog } from "./SettleDialog";
import { otherOf, owedText, owedWith, owesText, type Plan, planOf, type TabTotals, tabTotals } from "./shares";

type Tab = SettleView["tabs"][number];

/** The most items one press adds, which is what the server takes. */
const ADD_LIMIT = 200;

export function SettleScreen({
  planId,
  tabId,
  onOpenTab,
}: {
  planId: string;
  tabId: string | undefined;
  onOpenTab: (id: string) => void;
}) {
  usePageTitle("Settle up");
  const settle = useQuery(settleQuery(planId));
  if (settle.isPending) return <Panel aria-busy="true" className="h-[420px]" />;
  if (settle.isError) {
    return (
      <Panel>
        <h1 className="font-display text-hero font-bold">Settle up</h1>
        <p className="mt-3 text-slate">{settle.error.message}</p>
        <Link
          to="/plans/$planId/settings/$section"
          params={{ planId, section: "shared-expenses" }}
          className="mt-4 inline-block font-semibold underline"
        >
          Open Settings
        </Link>
      </Panel>
    );
  }
  const v = settle.data;
  const tab = v.tabs.find((t) => t.id === tabId) ?? v.tabs.find((t) => t.isDefault) ?? v.tabs[0] ?? null;
  return <OpenTab planId={planId} v={v} tab={tab} onOpenTab={onOpenTab} />;
}

function OpenTab({
  planId,
  v,
  tab,
  onOpenTab,
}: {
  planId: string;
  v: SettleView;
  tab: Tab | null;
  onOpenTab: (id: string) => void;
}) {
  const writes = useSettleWrites(planId);
  const navigate = useNavigate();
  const wide = useWide();
  const today = useToday();
  const currency = useCurrency();
  const [byCategory, setByCategory] = useState(false);
  const [editing, setEditing] = useState<SettleItem | null>(null);
  /** The tab being named: one that's open, or a new one, which `adding` puts everything that's ready on. */
  const [naming, setNaming] = useState<{ tabId: string | null; name: string; adding?: boolean } | null>(null);
  const [settling, setSettling] = useState<string | null>(null);
  const me = planOf(v, planId);
  const other = otherOf(v, planId);
  const sharedName = useMemo(() => new Map(v.sharedCategories.map((c) => [c.id, c.name])), [v.sharedCategories]);
  const items = tab?.items ?? [];
  const totals = useMemo(() => tabTotals(v, tab?.items ?? [], planId), [v, tab, planId]);
  const ready = v.toShare.filter((i) => i.sharedCategoryId !== null).slice(0, ADD_LIMIT);
  const list = { v, me, sharedName, onOpen: setEditing, buttonRoom: v.toShare.length > 0 };
  const withWaiting = owesText(other.personName, owedWith(v, [...items, ...v.toShare], planId), currency).replace(
    /^You/,
    "you",
  );

  const add = (added: SettleItem[]) => {
    // With no tab open, adding them all opens a new one, which is named first.
    if (!tab) return setNaming({ tabId: null, name: DEFAULT_TAB_NAME, adding: true });
    void writes.move.run({ itemIds: added.map((i) => i.id), tabId: tab.id }).catch(() => {});
  };
  /** As in the rows to approve: an outline on a phone, where it's pressed most, and quieter on a wider screen. */
  const rowButton = wide
    ? ({ variant: "secondary", className: "min-h-6! px-2! py-0!" } as const)
    : ({ variant: "outline" } as const);

  return (
    <main className="flex w-full flex-col gap-[18px] sm:gap-3">
      {v.tabs.length > 1 && (
        <nav aria-label="Open tabs" className="flex flex-wrap gap-1.5">
          {v.tabs.map((t) => (
            <Link
              key={t.id}
              to="/plans/$planId/settle"
              params={{ planId }}
              search={{ tab: t.id }}
              aria-current={t.id === tab?.id ? "page" : undefined}
              className={cx(
                "flex h-7 items-center rounded-control px-3 text-small outline-none focus-visible:outline-2 focus-visible:outline-focus max-sm:h-10",
                t.id === tab?.id ? "bg-ink font-semibold text-on-ink" : "bg-nav text-ink hover:bg-raised",
              )}
            >
              {t.name}
            </Link>
          ))}
        </nav>
      )}

      <TabHeader
        tab={tab}
        totals={totals}
        otherName={other.personName}
        toShare={v.toShare.length}
        onSettle={() => tab && setSettling(tab.id)}
        menu={
          <TabMenu
            tab={tab}
            onNew={() => setNaming({ tabId: null, name: DEFAULT_TAB_NAME })}
            onRename={() => tab && setNaming({ tabId: tab.id, name: tab.name })}
            onRemove={() => tab && void writes.updateTab.run({ tabId: tab.id, remove: true }).catch(() => {})}
          />
        }
      />

      {v.toShare.length > 0 && (
        <Panel tone="approve" aria-label="Not on a tab" className="pt-1.5 pb-1.5">
          <div className="flex min-h-11 flex-wrap items-center justify-between gap-x-3 gap-y-1.5 max-sm:py-1.5 sm:min-h-8">
            <div className="flex min-w-[160px] flex-1 flex-wrap items-baseline gap-x-3">
              <h2 className="font-display text-subtitle font-bold">{v.toShare.length} to add to a tab</h2>
              <p className="text-small">
                Once {v.toShare.length === 1 ? "it's" : "they're"} added, {withWaiting}.
              </p>
            </div>
            {ready.length > 0 && (
              <Button
                saves
                variant="primary"
                size="small"
                isDisabled={writes.move.pending || writes.addAll.pending}
                onPress={() => add(ready)}
              >
                Add {ready.length > 1 && ready.length === v.toShare.length ? `all ${ready.length}` : ready.length} to{" "}
                {tab?.name ?? "a new tab"}
              </Button>
            )}
          </div>
          <ItemList
            {...list}
            tone="approve"
            items={v.toShare}
            action={(item) => {
              const what = item.description || "Shared item";
              // Without a category, the row's "Needs a category" asks for one. On a phone it's the button at the end.
              if (item.sharedCategoryId === null) {
                return wide ? null : (
                  <Button
                    saves
                    {...rowButton}
                    size="small"
                    aria-label={`Categorize ${what}`}
                    onPress={() => setEditing(item)}
                  >
                    Categorize
                  </Button>
                );
              }
              return tab ? (
                <Button
                  saves
                  {...rowButton}
                  size="small"
                  aria-label={`Add ${what} to ${tab.name}`}
                  isDisabled={writes.move.pending}
                  onPress={() => add([item])}
                >
                  Add
                </Button>
              ) : null;
            }}
          />
        </Panel>
      )}

      {/* An empty tab shows too, so it's clear that one is open. */}
      {tab && items.length === 0 && (
        <Panel aria-label={`On ${tab.name}`} className="flex flex-wrap items-baseline gap-x-3">
          <h2 className="font-display text-subtitle font-bold">Nothing on {tab.name} yet</h2>
          {v.toShare.length > 0 && <p className="text-small text-slate">Add transactions from the list above.</p>}
        </Panel>
      )}
      {tab && items.length > 0 && (
        <Panel aria-label={`On ${tab.name}`} className="pt-1.5 pb-1.5">
          <div className="flex min-h-11 flex-wrap items-center gap-x-3 sm:min-h-8">
            <h2 className="font-display text-subtitle font-bold">
              {items.length} on {tab.name}
            </h2>
            {items.length > 1 && (
              <p className="text-small text-slate max-sm:hidden">Since {dayLabel(items[0]!.date, today)}.</p>
            )}
            {totals.categories.length > 0 && <ViewSwitch byCategory={byCategory} onChange={setByCategory} />}
          </div>
          {byCategory && totals.categories.length > 0 ? (
            <CategoryTable
              totals={totals}
              otherName={other.personName}
              sharedName={sharedName}
              buttonRoom={list.buttonRoom}
            />
          ) : (
            <ItemList {...list} tone="plain" items={items} />
          )}
        </Panel>
      )}
      {v.settled.length > 0 && <RecentlySettled v={v} me={me} writes={writes} />}

      <AppDialog isOpen={settling !== null} onClose={() => setSettling(null)} title="Settle up" size="large">
        {settling && (
          <SettleDialog
            planId={planId}
            tabId={settling}
            v={v}
            me={me}
            writes={writes}
            onSettled={(settlementId) =>
              void navigate({ to: "/plans/$planId/settle/$settlementId", params: { planId, settlementId } })
            }
            onClose={() => setSettling(null)}
          />
        )}
      </AppDialog>
      <AppDialog
        isOpen={editing !== null}
        onClose={() => setEditing(null)}
        title={editing?.description || "Shared item"}
        size="medium"
      >
        {editing && (
          <ItemForm item={editing} v={v} me={me} tab={tab} writes={writes} onClose={() => setEditing(null)} />
        )}
      </AppDialog>
      <NameDialog
        name={naming ? naming.name : null}
        isNew={!naming?.tabId}
        title={naming?.tabId ? "Rename the tab" : naming?.adding ? "Add to a new tab" : "Open a new tab"}
        label="Tab name"
        action={naming?.tabId ? "Rename" : naming?.adding ? "Add" : "Open"}
        onSave={async (name) => {
          if (naming?.tabId) await writes.updateTab.run({ tabId: naming.tabId, name });
          else if (naming?.adding) await writes.addAll.run(name);
          else onOpenTab((await writes.createTab.run(name)).value.id);
        }}
        onClose={() => setNaming(null)}
      />
    </main>
  );
}

interface TabHeaderProps {
  tab: Tab | null;
  totals: TabTotals;
  otherName: string;
  toShare: number;
  menu: ReactNode;
  onSettle: () => void;
}

/**
 * Who owes whom, with the sum behind it: what you paid less your share, or the other way round when you owe.
 * It stays at the top like an account's balances. Settle up is the main button once nothing waits to be shared.
 */
function TabHeader({ tab, totals, otherName, toShare, menu, onSettle }: TabHeaderProps) {
  const wide = useWide();
  const { owedToMe } = totals;
  const first = tab?.items[0];
  const paid = { label: "You paid", amount: totals.paid };
  const share = { label: "Your share", amount: totals.share };
  const sum = owedToMe >= 0 ? ([paid, share] as const) : ([share, paid] as const);
  const settleButton = first && (
    <Button saves variant={toShare === 0 ? "coin" : "secondary"} size="small" onPress={onSettle}>
      Settle up
    </Button>
  );
  const words = !first
    ? `Nothing to settle with ${otherName}`
    : owedToMe === 0
      ? `You and ${otherName} are all square`
      : owedToMe > 0
        ? `${otherName} owes you`
        : `You owe ${otherName}`;
  return (
    <StickyHeader
      label="Who owes whom"
      line={
        <>
          {!first && toShare === 0 && (
            <p>
              Transactions you mark as shared appear here. Add them to a tab, then settle the tab when one of you pays
              the other.
            </p>
          )}
          {first && (
            <p className="roomy:hidden">
              {owedToMe >= 0 ? (
                <>
                  You paid <Money amount={totals.paid} />, less your share of <Money amount={totals.share} />.
                </>
              ) : (
                <>
                  Your share is <Money amount={totals.share} />, less the <Money amount={totals.paid} /> you paid.
                </>
              )}
            </p>
          )}
          {!wide && (
            <div className="mt-2 flex basis-full gap-2">
              {settleButton}
              {menu}
            </div>
          )}
        </>
      }
    >
      <div className="flex min-w-0 items-center gap-1 max-sm:flex-1">
        {/* On a phone the amount goes to the right, where an account has its balance. */}
        <h1
          className={cx(
            headingClass,
            "max-sm:flex max-sm:flex-1 max-sm:items-baseline max-sm:justify-between max-sm:gap-3",
          )}
        >
          <span>{words}</span>{" "}
          {first && owedToMe !== 0 && <Money amount={cents(Math.abs(owedToMe))} className="font-extrabold" />}
        </h1>
        {wide && menu}
      </div>
      {wide && first && (
        <div className="flex flex-none items-center gap-5">
          <div className="flex items-end gap-2.5 tight:hidden">
            <ColumnTotal label={sum[0].label} amount={sum[0].amount} />
            <span className="leading-tight text-slate">
              <span aria-hidden="true">−</span>
              <span className="sr-only">less</span>
            </span>
            <ColumnTotal label={sum[1].label} amount={sum[1].amount} />
          </div>
          {settleButton}
        </div>
      )}
    </StickyHeader>
  );
}

function TabMenu({
  tab,
  onNew,
  onRename,
  onRemove,
}: {
  tab: Tab | null;
  onNew: () => void;
  onRename: () => void;
  onRemove: () => void;
}) {
  return (
    <ActionMenu
      label="Change the tabs"
      trigger={
        <AriaButton
          aria-label="Change tabs"
          className="grid size-9 flex-none place-items-center rounded-control text-ink outline-none data-hovered:bg-raised data-focus-visible:outline-2 data-focus-visible:outline-focus max-sm:size-10 max-sm:bg-raised"
        >
          <svg aria-hidden="true" viewBox="0 0 16 16" className="size-4" fill="currentColor">
            <circle cx="3" cy="8" r="1.5" />
            <circle cx="8" cy="8" r="1.5" />
            <circle cx="13" cy="8" r="1.5" />
          </svg>
        </AriaButton>
      }
    >
      <ActionItem onAction={onNew}>Open a new tab</ActionItem>
      {tab && <ActionItem onAction={onRename}>Rename {tab.name}</ActionItem>}
      {tab && !tab.isDefault && tab.items.length === 0 && (
        <ActionItem onAction={onRemove}>Remove {tab.name}</ActionItem>
      )}
    </ActionMenu>
  );
}

/** What the tab's panel lists: its items, or what they come to in each shared category. */
function ViewSwitch({ byCategory, onChange }: { byCategory: boolean; onChange: (byCategory: boolean) => void }) {
  return (
    <div role="group" aria-label="Show" className="ml-auto flex gap-0.5 rounded-control bg-track p-0.5 text-small">
      {[false, true].map((view) => (
        <button
          key={String(view)}
          type="button"
          aria-pressed={byCategory === view}
          onClick={() => onChange(view)}
          className={cx(
            "min-h-10 cursor-default rounded-tab px-3 font-semibold outline-none focus-visible:outline-2 focus-visible:outline-focus sm:min-h-6 sm:px-2",
            byCategory === view ? "bg-raised" : "text-slate hover:text-ink",
          )}
        >
          {view ? "By category" : "Items"}
        </button>
      ))}
    </div>
  );
}

/**
 * The last few settlements, each opening its receipt. They're history, so they sit quietly on the page
 * rather than in a panel.
 */
function RecentlySettled({ v, me, writes }: { v: SettleView; me: Plan; writes: SettleWrites }) {
  const currency = useCurrency();
  const { timeZone } = usePlanSettings();
  const today = useToday();
  const other = otherOf(v, me.id).personName;
  return (
    <section aria-label="Recently settled" className="px-(--panel-x) pt-1.5 text-small text-slate">
      <h2 className="flex min-h-8 items-center font-semibold">Recently settled</h2>
      <ul>
        {v.settled.map((settlement) => (
          <li key={settlement.id} className={cx("flex items-center gap-x-2.5", rowRule())}>
            <Link
              to="/plans/$planId/settle/$settlementId"
              params={{ planId: me.id, settlementId: settlement.id }}
              className="group flex min-h-10 min-w-0 flex-1 cursor-default items-center gap-x-2.5 rounded-tab text-left outline-none hover:text-ink focus-visible:outline-2 focus-visible:outline-focus sm:min-h-7"
            >
              <span className="tabular w-[100px] flex-none max-sm:w-auto">
                {dayLabel(todayIn(timeZone, settlement.settledAt), today)}
              </span>
              <span {...clipped()} className="min-w-0 flex-1 truncate group-hover:underline">
                {settlement.tabName}
              </span>
              <span className="flex-none">
                {owedText(other, cents(me.id === v.planA.id ? settlement.netA : -settlement.netA || 0), currency)}
              </span>
            </Link>
            <Button
              saves
              size="small"
              variant="quiet"
              className="-mr-3.5 sm:-mr-2.5 sm:min-h-6! sm:py-0!"
              aria-label={`Undo settling ${settlement.tabName}`}
              isDisabled={writes.undoSettlement.pending}
              onPress={() => void writes.undoSettlement.run(settlement.id).catch(() => {})}
            >
              Undo
            </Button>
          </li>
        ))}
      </ul>
    </section>
  );
}
