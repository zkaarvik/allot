import { useQuery } from "@tanstack/react-query";
import { Link } from "@tanstack/react-router";
import {
  type CSSProperties,
  type ReactNode,
  type RefObject,
  memo,
  useContext,
  useEffect,
  useId,
  useLayoutEffect,
  useRef,
  useState,
} from "react";
import { Button as AriaButton } from "react-aria-components";
import { assignLimitText, lastAssignable } from "../../domain/assignLimit";
import { type Cents, cents, negate } from "../../domain/money";
import { useWide } from "../accounts/rows";
import { columnEms } from "../lib/amountEms";
import { useReadOnly } from "../lib/connection";
import { useOld } from "../lib/oldFigures";
import { usePageTitle } from "../lib/pageTitle";
import { useCurrency, useFormatMoney } from "../lib/planSettings";
import { type Month, monthName } from "../../domain/months";
import { NEEDS_CATEGORY } from "../../domain/registerSearch";
import { useAssignMany, useCategoryWrites } from "../lib/manage";
import { useShortcuts } from "../lib/shortcuts";
import { useThisMonth } from "../lib/thisMonth";
import { useDetailsPlace } from "../lib/useBeside";
import {
  type MonthCategory,
  type MonthView,
  monthQuery,
  planKeys,
  useAssign,
  useCreate,
  useMonthsBeside,
  useMove,
} from "../lib/plan";
import { categoriesQuery } from "../lib/register";
import { Blank } from "../ui/Blank";
import { LoadingPanel } from "../ui/LoadingPanel";
import { Button } from "../ui/Button";
import { Coin, CoinAmount } from "../ui/Coin";
import { ColumnTotal } from "../ui/ColumnTotal";
import { CountedMoney, CountingScope } from "../ui/counting";
import { cx } from "../ui/cx";
import { keepFocus, nothingFocused, useOpener } from "../ui/focus";
import { Dims } from "../ui/Dims";
import { useSideways } from "../ui/useSideways";
import { MenuArea, type MenuPoint, onRightClick } from "../ui/Menu";
import { Money } from "../ui/Money";
import { NameDialog } from "../ui/NameDialog";
import { Panel, rowRule } from "../ui/Panel";
import { Slot, SlotLoading } from "../ui/Slot";
import { Surface } from "../ui/Surface";
import { useScrolledPast } from "../ui/useScrolledPast";
import { ArrowDown } from "../ui/icons";
import { AccountList } from "./AccountList";
import { AddForm } from "./AddForm";
import { AssignedField, focusAssignedBeside } from "./AssignedField";
import type { WaitingMoney } from "./AssignKeys";
import { useCoinDrop } from "./coinDrop";
import { EditCategoryDialog, RemoveCategoryDialog, type RemoveRequest } from "./CategoryDialogs";
import { CategoryDetails, CategoryDetailsLoading } from "./CategoryDetails";
import { CategoryMenu, GroupMenu, MenuGroup, nameButton } from "./CategoryMenu";
import { GettingStarted } from "./GettingStarted";
import { MonthNav } from "./MonthNav";
import { MonthNotes, MonthNotesLoading } from "./MonthNotes";
import { OwedLink } from "./OwedLink";
import { reachableTargets, underTarget } from "./quickAssign";
import { HideDialog } from "./HideDialog";
import { hiddenMoney, type HideRequest, hidingMoney } from "./hiding";
import { MoveFromRow, MoveMoney, type MoveRequest, type Pot, RowMove } from "./MoveMoney";
import { categoryTotals, planTotals } from "./totals";
import { countHidden, type NamedGroup, visibleGroups } from "./visibleGroups";

/**
 * The widths of the amounts' columns, the same in every row. Each is at least the first size here, and grows for the
 * month's longest amount (`columnEms`, set in PlanMonth), with the room around it. By the plan's own width, the
 * amounts tighten (under 596 px), Spent goes (under 500), and the slot leaves its amount alone (under 380).
 * Beside an amount, the slot shrinks before the column grows.
 */
const widths = cx(
  // An Assigned field's text is 16px on a phone.
  "[--assigned-width:max(90px,calc(var(--assigned-ems)*16px+14px))] [--available-width:max(104px,calc(var(--available-ems)*1em+22px))]",
  // A small phone has no room to spare for Available, so the names get it.
  "max-[22.5rem]:[--available-width:max(80px,calc(var(--available-ems)*1em+22px))]",
  "sm:[--assigned-width:max(88px,calc(var(--assigned-ems)*1em+18px))] sm:[--available-width:max(92px,calc(var(--available-ems)*1em+18px))]",
  "sm:@min-[380px]/plan:[--available-width:max(126px,calc(var(--available-ems)*1em+44px))]",
  "sm:@min-[500px]/plan:[--assigned-width:max(92px,calc(var(--assigned-ems)*1em+18px))] sm:@min-[500px]/plan:[--spent-width:88px] sm:@min-[500px]/plan:[--available-width:max(146px,calc(var(--available-ems)*1em+44px))]",
  "sm:@min-[596px]/plan:[--assigned-width:max(100px,calc(var(--assigned-ems)*1em+18px))] sm:@min-[596px]/plan:[--spent-width:100px] sm:@min-[596px]/plan:[--available-width:max(166px,calc(var(--available-ems)*1em+64px))]",
  "sm:@min-[820px]/plan:[--assigned-width:max(110px,calc(var(--assigned-ems)*1em+18px))] sm:@min-[820px]/plan:[--spent-width:110px] sm:@min-[820px]/plan:[--available-width:max(170px,calc(var(--available-ems)*1em+64px))]",
);

/**
 * The grid's columns, shared by the bar, the group headings and the rows, inside or beside `widths`. The name has the
 * room the amounts leave. On a phone, Spent is left out so the name, Assigned and the slot fit.
 */
const columns = cx(
  "grid grid-cols-[minmax(0,1fr)_var(--assigned-width)_var(--available-width)] items-center gap-x-1.5 sm:gap-x-0 sm:pr-2.5",
  "sm:@min-[500px]/plan:grid-cols-[minmax(0,1fr)_var(--assigned-width)_var(--spent-width)_var(--available-width)]",
);

/** The least the table takes on a wider screen: about 160px for the name, with the amounts. With less, it scrolls sideways. */
const leastWidth = cx(
  "sm:min-w-[calc(166px+var(--assigned-width)+var(--available-width))]",
  "sm:@min-[500px]/plan:min-w-[calc(170px+var(--assigned-width)+var(--spent-width)+var(--available-width))]",
);

/** Where Available's button ends: short of its column where there's room to spare, but never of its amount. */
const slotWidth = "sm:max-w-[max(150px,calc(var(--available-width)-16px))]";

/** Each cell's place in the grid. The name and every amount share the first line, whether or not there are details under it. */
const cell = {
  name: "col-start-1 row-start-1",
  details:
    "col-span-2 col-start-1 row-start-2 @min-[820px]/plan:col-span-1 @min-[820px]/plan:col-start-2 @min-[820px]/plan:row-start-1",
  assigned: "col-start-2 row-start-1",
  spent: "hidden sm:@min-[500px]/plan:col-start-3 sm:@min-[500px]/plan:row-start-1 sm:@min-[500px]/plan:block",
  available: "col-start-3 row-start-1 sm:@min-[500px]/plan:col-start-4",
};

/** The end of a detail, which only screen readers get where the name needs the room. */
const spareWords = "sm:@max-[596px]/plan:sr-only";

/**
 * On a wider screen the name stays in place while the amounts scroll sideways under it, with a shade along its edge.
 * It needs its row's background to cover them, so every row has one.
 */
const fixedName =
  "sm:sticky sm:left-0 sm:z-2 sm:col-start-1 sm:row-start-1 sm:self-stretch sm:bg-inherit sm:pl-2.5 sm:after:pointer-events-none sm:after:absolute sm:after:inset-y-0 sm:after:left-full sm:after:w-2 sm:after:bg-linear-to-r sm:after:from-ink/15 sm:after:to-transparent sm:after:opacity-0 sm:group-data-scrolled/sideways:after:opacity-100";

/**
 * A row's name with its details (what's owed, a target not reached). They come right after the name, so every row is
 * one line, and in a column of their own where the plan is wide enough. A phone has them under the name, in the row's own grid.
 */
const nameAndDetails = cx(
  "contents sm:flex sm:min-w-0 sm:items-center @min-[820px]/plan:grid @min-[820px]/plan:grid-cols-[minmax(0,1.3fr)_minmax(0,1fr)]",
  fixedName,
);

/** Details under the name are pulled up close to it, as far as a name of two lines allows. In a row they reach over the foot of the Assigned field, so only their link takes a press. */
const underName = "-mt-2.5 min-h-8 sm:mt-0 sm:min-h-0 sm:flex-none sm:pr-2";

/** Giving every dollar a job (product plan §5.1). */
export function PlanScreen({ planId, month }: { planId: string; month: Month }) {
  const view = useQuery(monthQuery(planId, month));
  // The names are the same every month, so they show while a month's figures load.
  const categoryList = useQuery({ ...categoriesQuery(planId), enabled: view.isPending });
  // Income isn't in the plan: it goes to "Waiting for a job".
  const named = categoryList.data?.groups
    .filter((g) => g.system !== "income")
    .map((g) => ({ ...g, categories: g.categories.filter((c) => c.role !== "income") }));
  // Without any categories the groups aren't rows yet (PlanMonth).
  const names = named?.some((g) => g.categories.length > 0) ? named : named && [];
  const old = useOld(planKeys.month(planId, month));
  const readOnly = useReadOnly();
  // Without a connection a month that isn't saved never loads.
  const loading = view.isPending && !readOnly;
  useMonthsBeside(planId, month, view.isSuccess && !readOnly);
  const assign = useAssign(planId, month);
  const move = useMove(planId, month);
  usePageTitle(`${monthName(month, useThisMonth())} plan`);

  const [editing, setEditing] = useState<MonthCategory | null>(null);
  const [removing, setRemoving] = useState<RemoveRequest | null>(null);
  /** What's being hidden while it still has money. Without any, it's hidden at once. */
  const [hiding, setHiding] = useState<HideRequest | null>(null);
  const writes = useCategoryWrites(planId);
  // Kept from month to month, so a category can be followed back through the year.
  const [openId, setOpenId] = useState<string | null>(null);
  /** The category whose row was right-clicked, and where. */
  const [menu, setMenu] = useState<{ categoryId: string; point: MenuPoint } | null>(null);
  const menuGroup = view.data?.groups.find((g) => g.categories.some((c) => c.id === menu?.categoryId));
  const menuCategory = menuGroup?.categories.find((c) => c.id === menu?.categoryId);
  const place = useDetailsPlace();
  const beside = place !== "sheet";
  const openGroup = view.data?.groups.find((g) => g.categories.some((c) => c.id === openId));
  const open = openGroup?.categories.find((c) => c.id === openId);
  const loadingGroup = beside && loading ? names?.find((g) => g.categories.some((c) => c.id === openId)) : undefined;
  const loadingOpen = loadingGroup?.categories.find((c) => c.id === openId);
  const limit = useAssignLimit(month);
  const actions: RowActions = {
    planId,
    limit,
    waiting: { amount: cents(view.data?.waiting ?? 0), empty: view.data?.empty ?? false },
    onAssign: (category, amount) => assign({ categoryId: category.id, amount, delta: amount - category.assigned }),
    onEdit: setEditing,
    onRemove: (category, mode) => setRemoving({ category, mode }),
    onHide,
    onDetails: setOpenId,
    onMenu: (category, point) => setMenu({ categoryId: category.id, point }),
    details: beside ? { openId: open?.id ?? null, onOpen: setOpenId, always: place === "side" } : null,
  };
  const isOpen = open !== undefined || loadingOpen !== undefined;
  const over = place === "over" && isOpen;
  /** Whether the details and notes have a column of their own. Otherwise the notes are under the plan, and a phone has none. */
  const inColumns = place === "side" || (place === "open" && isOpen);

  // However a category was opened, the arrows go on from it to the next one's Assigned field, which has its own keys from there.
  useShortcuts(beside && open !== undefined, (key, { target }) => {
    if (!open || (key !== "arrowdown" && key !== "arrowup")) return false;
    // Not from the sidebar. Nothing has the focus after a click on a row's empty part.
    if (target !== document.body && !(target instanceof Element && target.closest(`main, #${DETAILS}`))) return false;
    focusAssignedBeside(open.id, key === "arrowdown" ? 1 : -1);
    return true;
  });
  // Over the plan, the details are in the way of it, so they go as other things that cover the screen do.
  useShortcuts(over, (key) => {
    if (key !== "escape") return false;
    closeDetails();
    return true;
  });

  function onHide(request: HideRequest) {
    const { groupId, categoryId } = request;
    const group = view.data?.groups.find((g) => g.id === groupId);
    if (group && hidingMoney(group, categoryId).length > 0) return setHiding(request);
    const hide =
      categoryId === null
        ? writes.updateGroup.run({ groupId, hidden: true })
        : writes.updateCategory.run({ categoryId, hidden: true });
    void hide.catch(() => {});
  }

  // A deleted category takes its menu with it, so the focus goes to the next one in its group, the one before the
  // last, or the group itself.
  const nearRemoved = useRef<string[]>([]);
  function onRemoved({ category }: Pick<RemoveRequest, "category">) {
    const group = view.data?.groups.find((g) => g.categories.some((c) => c.id === category.id));
    if (!group) return;
    const ids = group.categories.map((c) => c.id);
    const index = ids.indexOf(category.id);
    const near = [...ids.slice(index + 1), ...ids.slice(0, index).reverse()];
    nearRemoved.current = [...near.map(nameId), groupHeading(group.id)];
  }
  /** The same for what's hidden: a group's place goes to the next group, or the one before the last. */
  function onHidden({ groupId, categoryId }: HideRequest) {
    const groups = view.data?.groups ?? [];
    const category = groups.flatMap((g) => g.categories).find((c) => c.id === categoryId);
    if (category) return onRemoved({ category });
    const ids = groups.map((g) => g.id);
    const index = ids.indexOf(groupId);
    nearRemoved.current = [...ids.slice(index + 1), ...ids.slice(0, index).reverse()].map(groupHeading);
  }
  /** Where the focus goes when either dialog closes. When nothing was removed, it's what opened the dialog. */
  function nearestLeft() {
    const ids = nearRemoved.current;
    nearRemoved.current = [];
    // Hidden ones aren't on the page.
    const near = ids.map((id) => document.getElementById(id)).find((element) => element !== null);
    return (near?.matches("button") ? near : near?.querySelector("button")) ?? null;
  }

  function closeDetails() {
    // A sheet puts the focus back by itself.
    if (openId && beside) document.getElementById(nameId(openId))?.focus();
    setOpenId(null);
  }

  /** Carries out a move, reading the latest amounts so quick changes in a row add up. */
  function onMove(from: Pot, to: Pot, amount: Cents) {
    const latest = (id: string) => view.data?.groups.flatMap((g) => g.categories).find((c) => c.id === id);
    if (from.kind === "category" && to.kind === "category") {
      move({ fromCategoryId: from.category.id, toCategoryId: to.category.id, amount });
    } else if (to.kind === "category") {
      const category = latest(to.category.id) ?? to.category;
      assign({ categoryId: category.id, amount: cents(category.assigned + amount), delta: amount });
    } else if (from.kind === "category") {
      const category = latest(from.category.id) ?? from.category;
      assign({ categoryId: category.id, amount: cents(category.assigned - amount), delta: negate(amount) });
    }
  }

  const details = view.data && open && openGroup && (
    <CategoryDetails
      key={open.id}
      id={DETAILS}
      planId={planId}
      month={month}
      category={open}
      groupName={openGroup.name}
      categories={visibleGroups(view.data.groups).flatMap((g) => g.categories)}
      waiting={view.data.waiting}
      onMove={onMove}
      onAssign={(amount) => actions.onAssign(open, amount)}
      limit={limit}
      menu={
        <CategoryMenu
          planId={planId}
          category={open}
          group={openGroup}
          onEdit={() => actions.onEdit(open)}
          onHide={() => onHide({ groupId: openGroup.id, categoryId: open.id })}
          onRemove={(mode) => actions.onRemove(open, mode)}
        />
      }
      onClose={closeDetails}
    />
  );

  return (
    <Dims amounts old={old}>
      <div className={cx("flex items-start gap-6 sm:gap-4", !inColumns && "flex-col")}>
        <main className={cx("@container/plan flex w-full min-w-0 flex-col gap-3", inColumns && "flex-1")}>
          {view.isError ? (
            <Panel>
              <p className="text-negative">{view.error.message}</p>
              <Button className="mt-3" onPress={() => void view.refetch()}>
                Try again
              </Button>
            </Panel>
          ) : (
            <CountingScope value={`${planId}/${month}`}>
              <PlanMonth
                planId={planId}
                month={month}
                view={view.data}
                names={names}
                openId={loadingOpen?.id}
                covered={over}
                inColumns={inColumns}
                onMove={onMove}
                actions={actions}
              />
            </CountingScope>
          )}
        </main>
        {beside && (
          <aside
            aria-label="Details, notes and accounts"
            // Beside a long plan it stays in view under the money waiting, and scrolls on its own when it's taller than the screen.
            // It can use the room below the page (112px, less 10), so the end of the page doesn't push it up over the money.
            className={cx(
              "flex flex-col gap-2.5",
              !inColumns && "w-full max-w-[320px]",
              inColumns &&
                "sticky top-[calc(var(--status-bar,0px)+var(--waiting-bar,0px)+10px)] mt-[var(--waiting-bar,0px)] max-h-[calc(100dvh-var(--status-bar,0px)-var(--waiting-bar,0px)-20px)] mb-[-102px] w-[290px] flex-none overflow-y-auto rounded-panel",
            )}
          >
            <div
              className={
                over
                  ? "fixed top-[var(--status-bar,0px)] right-0 bottom-0 z-30 w-[290px] animate-[slide-in_200ms_var(--ease-settle)] overflow-y-auto border-l border-rule bg-chalk shadow-pop"
                  : "contents"
              }
            >
              {details}
              {loadingGroup && loadingOpen && (
                <CategoryDetailsLoading
                  id={DETAILS}
                  planId={planId}
                  month={month}
                  category={loadingOpen}
                  groupName={loadingGroup.name}
                  onClose={closeDetails}
                />
              )}
            </div>
            {view.data && <MonthNotes key={month} planId={planId} month={month} notes={view.data.notes} />}
            {loading && <MonthNotesLoading month={month} />}
            <AccountList planId={planId} />
          </aside>
        )}
        {menu && menuGroup && menuCategory && (
          <CategoryMenu
            planId={planId}
            category={menuCategory}
            group={menuGroup}
            onEdit={() => actions.onEdit(menuCategory)}
            onHide={() => onHide({ groupId: menuGroup.id, categoryId: menuCategory.id })}
            onRemove={(mode) => actions.onRemove(menuCategory, mode)}
            at={{ point: menu.point, onClose: () => setMenu(null) }}
          />
        )}
        {view.data && (
          <EditCategoryDialog
            planId={planId}
            category={editing}
            groups={view.data.groups}
            onClose={() => setEditing(null)}
          />
        )}
        {!beside && (
          <Surface open={{ is: Boolean(details), onClose: closeDetails }} aria-label={open?.name ?? "Category"}>
            {details}
          </Surface>
        )}
        <RemoveCategoryDialog
          planId={planId}
          request={removing}
          onRemoved={onRemoved}
          restoreFocus={nearestLeft}
          onClose={() => setRemoving(null)}
        />
        {view.data && (
          <HideDialog
            planId={planId}
            month={month}
            request={hiding}
            groups={view.data.groups}
            canMove={limit === null}
            onHidden={onHidden}
            restoreFocus={nearestLeft}
            onClose={() => setHiding(null)}
          />
        )}
      </div>
    </Dims>
  );
}

interface PlanMonthProps {
  planId: string;
  month: Month;
  /**
   * Undefined while it loads: the month's name and the ways to other months stay as they are, and its figures are
   * blank. Without a connection they never come, so the plan says it isn't saved instead.
   */
  view: MonthView | undefined;
  /** The groups and categories without figures, for while the month loads. Undefined until they've loaded too. */
  names: NamedGroup[] | undefined;
  /** The category whose details are open while the month loads. */
  openId: string | undefined;
  /** Whether a category's details are over the plan's right side. Its table then ends where they start. */
  covered: boolean;
  /** Whether the details and notes are in a column beside the plan. What's at the top then goes over both. */
  inColumns: boolean;
  onMove: (from: Pot, to: Pot, amount: Cents) => void;
  actions: RowActions;
}

/** The open category's details, and the name in the plan that opens a category's. */
const DETAILS = "category-details";
const nameId = (categoryId: string) => `category-${categoryId}`;
const groupHeading = (groupId: string) => `group-${groupId}`;

function PlanMonth({ planId, month, view, names, openId, covered, inColumns, onMove, actions }: PlanMonthProps) {
  const [showHidden, setShowHidden] = useState(false);
  const [renaming, setRenaming] = useState<Group | null>(null);
  // The menu it was opened from is gone by the time the dialog closes, so the focus goes back to the group's name.
  const renamed = useRef<string | null>(null);
  useEffect(() => {
    if (!renaming && renamed.current && nothingFocused())
      document.getElementById(groupHeading(renamed.current))?.querySelector("button")?.focus();
    renamed.current = renaming?.id ?? null;
  }, [renaming]);
  const writes = useCategoryWrites(planId);
  const end = useRef<HTMLSpanElement>(null);

  const groups = view?.groups ?? [];
  // Hidden ones count: the plan has them, and "Show hidden categories" brings them back.
  const hasCategories = groups.some((g) => g.categories.length > 0);
  // Until there's a category, groups are only in Getting started, where they're filled.
  const visible = hasCategories ? visibleGroups(groups) : [];
  const categories = visible.flatMap((g) => g.categories);
  const overspent = categories.filter((c) => c.available < 0);
  const hiddenCount = hasCategories ? countHidden(groups) : 0;
  const leftOut = showHidden ? cents(0) : hiddenMoney(groups);
  const shown = showHidden && hiddenCount > 0 ? groups : visible;
  const moveProps = { categories, waiting: cents(view?.waiting ?? 0), onMove };
  const unsaved = useReadOnly() && !view;
  const wide = useWide();
  const waitingBar = useWaitingBarHeight(wide);
  // A plan without categories has no columns, and neither does a month that isn't saved.
  const hasColumns = view ? visible.length > 0 : !unsaved && names?.length !== 0;
  const { head, body } = useSideways(`${wide}/${hasColumns}/${view === undefined}`);

  const formatMoney = useFormatMoney();
  const currency = useCurrency();
  const ems = columnEms(
    shown.flatMap((g) => g.categories),
    currency,
  );

  return (
    <div
      className="contents"
      style={{ "--assigned-ems": ems.assigned, "--available-ems": ems.available } as CSSProperties}
    >
      {wide ? (
        // One piece that stays at the top: the month with its money waiting, over the columns' names and totals.
        <div data-plan-bar className="sticky top-[var(--status-bar,0px)] z-20 -mt-2.5 bg-mist pt-1.5">
          <div ref={waitingBar} className={cx("@container/plan flow-root", inColumns && overColumn)}>
            <WaitingBar
              planId={planId}
              month={month}
              view={view}
              overspent={overspent}
              targets={categories}
              moveProps={moveProps}
            />
          </div>
          {hasColumns && (
            // Apart from the table, so it can stay at the top of the page; it moves sideways with it.
            <div className={cx("@container/plan", covered && besideDetails)}>
              <div ref={head} className="group/sideways overflow-x-auto [scrollbar-width:none]">
                <Totals month={month} view={view} />
              </div>
            </div>
          )}
        </div>
      ) : (
        <>
          {!unsaved && (
            <Waiting
              end={end}
              planId={planId}
              month={month}
              view={view}
              overspent={overspent}
              targets={categories}
              moveProps={moveProps}
            />
          )}
          {hasColumns && <PlanBar end={end} month={month} view={view} firstOver={overspent[0]} moveProps={moveProps} />}
        </>
      )}
      {view ? (
        <>
          {/* On a wider screen the groups are one table, each under its own band. */}
          <Sideways table={body} covered={covered}>
            <NeedsCategory planId={planId} view={view} />
            <OwedUnplaced planId={planId} view={view} />
            {/* Keyed, so what's typed for one plan isn't shown in another. */}
            <GettingStarted key={planId} planId={planId} groups={groups} />
            {shown.map((group) => (
              <GroupPanel
                key={group.id}
                group={group}
                // Moving up and down counts hidden groups and categories too, so the order is the same either way.
                fullGroup={groups.find((g) => g.id === group.id) ?? group}
                groups={groups}
                moveProps={moveProps}
                actions={actions}
                onRenameGroup={() => setRenaming(group)}
              />
            ))}
          </Sideways>
          <div className="flex flex-wrap items-center gap-2">
            {/* Until there's a category, Getting started has its own way to add groups. */}
            {hasCategories && <AddGroup planId={planId} />}
            {hiddenCount > 0 && (
              <Button variant="quiet" size="small" onPress={() => setShowHidden((v) => !v)} className="text-slate">
                {showHidden ? "Leave out hidden categories" : `Show hidden categories (${hiddenCount})`}
              </Button>
            )}
            {/* The totals count it, so it's said while its rows are left out. */}
            {leftOut !== 0 && (
              <p className="px-2.5 text-small text-slate">{formatMoney(leftOut)} available in hidden categories</p>
            )}
          </div>
        </>
      ) : unsaved ? (
        <LoadingPanel className="" />
      ) : (
        <GroupsLoading
          table={body}
          covered={covered}
          groups={names && (showHidden ? names : visibleGroups(names))}
          openId={openId}
        />
      )}
      <NameDialog
        name={renaming?.name ?? null}
        title={renaming ? `Rename ${renaming.name}` : ""}
        label="Group name"
        action="Rename"
        onSave={(name) => writes.renameGroup.run({ groupId: renaming?.id ?? "", name })}
        onClose={() => setRenaming(null)}
      />
    </div>
  );
}

/** Leaves the room that the details take over the plan, from the window's edge: their 290px, less the page's margin. */
const besideDetails = "mr-[276px]";

/** Reaches over the column of details and notes too: its 290px, and the gap before it. */
const overColumn = "w-[calc(100%+306px)]";

/** Gives the height of the bar with the money waiting as --waiting-bar, for the details and notes to stay under it. */
function useWaitingBarHeight(wide: boolean) {
  const bar = useRef<HTMLDivElement>(null);
  useLayoutEffect(() => {
    const root = document.documentElement;
    if (!wide || !bar.current) return;
    const { current } = bar;
    const measure = () => root.style.setProperty("--waiting-bar", `${current.offsetHeight}px`);
    // Once before the first paint, so the column doesn't start under the bar.
    measure();
    const observer = new ResizeObserver(measure);
    observer.observe(current);
    return () => {
      observer.disconnect();
      root.style.removeProperty("--waiting-bar");
    };
  }, [wide]);
  return bar;
}

/** The plan's groups. On a wider screen they scroll sideways when there isn't room for the last of their columns. */
function Sideways({
  table,
  covered,
  children,
  ...props
}: {
  table: RefObject<HTMLDivElement | null>;
  covered: boolean;
  children: ReactNode;
  role?: "group";
  "aria-busy"?: boolean;
  "aria-label"?: string;
}) {
  return (
    <div className={cx("@container/plan relative sm:-mt-3", covered && besideDetails)}>
      {/* What gets the focus is brought clear of the names. */}
      <div ref={table} className="group/sideways peer sm:scroll-pl-[160px] sm:overflow-x-auto">
        <div {...props} className={cx("flex flex-col gap-3 sm:gap-0", widths, leastWidth)}>
          {children}
        </div>
      </div>
      <span
        aria-hidden="true"
        className="pointer-events-none absolute inset-y-0 right-0 hidden w-3 bg-linear-to-l from-ink/15 to-transparent peer-data-more:sm:block"
      />
    </div>
  );
}

/** Why money can't be assigned in this month, when it's too far ahead, or null when it can. */
function useAssignLimit(month: Month): string | null {
  const today = useThisMonth();
  return month > lastAssignable(today) ? assignLimitText(today) : null;
}

interface RowActions {
  planId: string;
  /** Why more can't be assigned, in a month too far ahead. */
  limit: string | null;
  waiting: WaitingMoney;
  onAssign: (category: MonthCategory, amount: Cents) => void;
  onEdit: (category: MonthCategory) => void;
  /** Opens a category's details, wherever they go. */
  onDetails: (categoryId: string) => void;
  onRemove: (category: MonthCategory, mode: RemoveRequest["mode"]) => void;
  /** Hides a category or a group, asking first about the money it has. */
  onHide: (request: HideRequest) => void;
  /** Opens the ways to change a category, where its row was right-clicked. */
  onMenu: (category: MonthCategory, at: MenuPoint) => void;
  /** Which category's details are open beside the plan, or null on a phone, where they're in a sheet over it. */
  details: {
    openId: string | null;
    onOpen: (categoryId: string) => void;
    /** Whether they always have their room. Otherwise opening them moves the columns, so using a row's amounts or links doesn't. */
    always: boolean;
  } | null;
}

type MoveProps = { categories: MonthCategory[]; waiting: Cents; onMove: PlanMonthProps["onMove"] };

interface WaitingProps {
  end: RefObject<HTMLSpanElement | null>;
  planId: string;
  month: Month;
  /** Undefined while the month loads. */
  view: MonthView | undefined;
  overspent: MonthCategory[];
  /** The categories whose targets "Assign all targets" fills. */
  targets: MonthCategory[];
  moveProps: MoveProps;
}

/** One thing to do about the plan, drawn as the main button or a lesser one. */
type Action = (variant: "primary" | "secondary" | "quiet") => ReactNode;

/** A button's words. On a phone the main one is beside the coin, so its amount is only for screen readers and a long name is cut off. */
function Words({ action, amount, short }: { action: string; amount: string; short: boolean }) {
  if (!short) return `${action}${amount}`;
  return (
    <>
      <span aria-hidden="true" className="truncate sm:hidden">
        {action}
      </span>
      <span className="max-sm:sr-only">{`${action}${amount}`}</span>
    </>
  );
}

/** What can be done about the money waiting, and about the first overspent category: above the plan and in its bar. */
function moneyActions(
  waiting: Cents,
  firstOver: MonthCategory | undefined,
  moveProps: MoveProps,
  formatMoney: (amount: Cents) => string,
) {
  const action =
    (key: string, request: MoveRequest, label: string, amount: string): Action =>
    (variant) => (
      <MoveMoney key={key} request={request} {...moveProps}>
        <Button saves variant={variant} size="small" className="max-w-full min-w-0 max-sm:px-3">
          <Words action={label} amount={amount} short={variant === "primary"} />
        </Button>
      </MoveMoney>
    );
  const back = negate(waiting);
  const over = negate(firstOver?.available ?? cents(0));
  return {
    assign:
      // Without a category there's nowhere to assign it.
      waiting > 0 && moveProps.categories.length > 0
        ? action(
            "assign",
            { fixed: { kind: "waiting" }, direction: "from", amount: waiting },
            "Assign",
            ` ${formatMoney(waiting)}`,
          )
        : null,
    takeBack:
      waiting < 0
        ? action(
            "take-back",
            { fixed: { kind: "waiting" }, direction: "to", amount: back },
            "Take back",
            ` ${formatMoney(back)}`,
          )
        : null,
    cover: firstOver
      ? action(
          "cover",
          { fixed: { kind: "category", category: firstOver }, direction: "to", amount: over },
          `Cover ${firstOver.name}`,
          `, ${formatMoney(over)} over`,
        )
      : null,
  };
}

/** Everything that can be done about the money: assign it or take it back, reach the targets, cover a category, categorize. Nothing while the month loads. */
function useActions({ planId, month, view, overspent, targets, moveProps }: Omit<WaitingProps, "end">) {
  const formatMoney = useFormatMoney();
  const assignMany = useAssignMany(planId, month);
  const limit = useAssignLimit(month);
  const waiting = cents(view?.waiting ?? 0);
  const reachable = reachableTargets(targets, waiting);
  const reachTargets: Action | null = reachable
    ? (variant) => (
        <Button
          key="targets"
          saves
          variant={variant}
          size="small"
          isDisabled={assignMany.pending}
          onPress={() => void assignMany.run({ amounts: reachable.amounts, reason: "targets" }).catch(() => {})}
        >
          Assign {formatMoney(reachable.total)} to reach{" "}
          {reachable.count === 1 ? "1 target" : `${reachable.count} targets`}
        </Button>
      )
    : null;
  const categorise: Action | null =
    // A month with a row for them in the plan says it there. There's no amount: the total has money in and out
    // taken off each other.
    view && view.needCategory.count > 0 && !needsCategoryShown(view)
      ? () => (
          <p key="categorise" className="text-small text-slate">
            {view.needCategory.count === 1 ? "1 transaction needs" : `${view.needCategory.count} transactions need`} a
            category.{" "}
            <Link
              to="/plans/$planId/accounts"
              params={{ planId }}
              search={toCategorize}
              className="font-semibold text-ink underline outline-none focus-visible:outline-2 focus-visible:outline-focus max-sm:inline-block max-sm:py-2"
            >
              Categorize
            </Link>
          </p>
        )
      : null;
  // Too far ahead, nothing can be assigned or moved, so the reason is there instead.
  if (limit) return { assign: null, takeBack: null, cover: null, reachTargets: null, categorise, limit };
  return { ...moneyActions(waiting, overspent[0], moveProps, formatMoney), reachTargets, categorise, limit };
}

/** The coin with the money waiting, dropping as the last dollar gets a job. */
function WaitingCoin({ planId, view }: { planId: string; view: MonthView }) {
  const coinDrop = useCoinDrop(planId, view);
  return <Coin amount={cents(view.waiting)} empty={view.empty} size="bar" {...coinDrop} />;
}

/**
 * Keeps an element's place as tall as it was while the month loads, so the plan doesn't move up while what can be
 * done about the money is left out, and down again when it's back.
 */
function useHeldHeight(loading: boolean) {
  const element = useRef<HTMLElement>(null);
  const height = useRef(0);
  useLayoutEffect(() => {
    const el = element.current;
    if (!el) return;
    if (loading) {
      // Below the element, so what's in it stays where it was.
      el.style.marginBottom = `${Math.max(0, height.current - el.offsetHeight)}px`;
      return;
    }
    el.style.marginBottom = "";
    // Noted once the page is laid out. Asking for it here would lay out the whole plan again in the middle of a change.
    const observer = new ResizeObserver(() => (height.current = el.offsetHeight));
    observer.observe(el);
    return () => observer.disconnect();
  }, [loading]);
  return element;
}

/** On a wider screen: the month, the coin with the money waiting, and what to do about it, on one line. */
function WaitingBar({ planId, month, view, overspent, targets, moveProps }: Omit<WaitingProps, "end">) {
  const section = useHeldHeight(!view);
  const readOnly = useReadOnly();
  // What's been done is no longer offered.
  useEffect(() => keepFocus(section.current), [section]);
  const { assign, takeBack, cover, reachTargets, categorise, limit } = useActions({
    planId,
    month,
    view,
    overspent,
    targets,
    moveProps,
  });
  return (
    <section
      ref={section}
      aria-label="Waiting for a job"
      // Between lines there's room for the way back to this month, which hangs below the month's name.
      className="flex min-h-13 flex-wrap items-center gap-x-5 gap-y-2.5 pb-1.5"
    >
      <MonthNav planId={planId} month={month} />
      {view ? (
        <WaitingCoin planId={planId} view={view} />
      ) : (
        !readOnly && (
          <span className="flex items-center gap-2.5">
            <span aria-hidden="true" className="size-10 flex-none rounded-full bg-well" />
            <Blank className="w-28 text-[1.75rem]" />
          </span>
        )
      )}
      <div className="flex flex-wrap items-center gap-1.5">
        {(assign ?? takeBack)?.("primary")}
        {cover?.("secondary")}
        {reachTargets?.("quiet")}
        {view && limit && <p className="text-small text-slate">{limit}</p>}
      </div>
      {categorise?.("secondary")}
    </section>
  );
}

/** On a phone: the coin with the money waiting, the most urgent thing to do, and the rest when asked. The month is in the header above. */
function Waiting({ end, planId, month, view, overspent, targets, moveProps }: WaitingProps) {
  const [showRest, setShowRest] = useState(false);
  const restId = useId();
  const section = useHeldHeight(!view);
  const { assign, takeBack, cover, reachTargets, categorise, limit } = useActions({
    planId,
    month,
    view,
    overspent,
    targets,
    moveProps,
  });
  const [first, ...others] = [takeBack, cover, assign, reachTargets].filter((a) => a !== null);
  const rest = categorise ? [categorise, ...others] : others;
  return (
    <section ref={section} aria-label="Waiting for a job" className="relative flex flex-col gap-2">
      {/* As far above the section's end as the plan's bar stays below the top of the screen, so it leaves the screen as the whole section has gone. */}
      <span ref={end} aria-hidden="true" className="absolute bottom-[var(--status-bar,env(safe-area-inset-top))]" />
      <div className="flex min-h-11 items-center gap-2">
        {view ? (
          <WaitingCoin planId={planId} view={view} />
        ) : (
          <>
            <span aria-hidden="true" className="size-10 flex-none rounded-full bg-well" />
            <Blank className="w-28 text-[1.375rem]" />
          </>
        )}
        <div className={cx("ml-auto flex min-w-0 items-center", rest.length > 0 && "-mr-2")}>
          {first?.("primary")}
          {rest.length > 0 && (
            <Button
              variant="quiet"
              size="small"
              aria-label={`${rest.length} more to sort out`}
              aria-expanded={showRest}
              aria-controls={showRest ? restId : undefined}
              onPress={() => setShowRest((v) => !v)}
              className="w-10 flex-none px-0! text-slate"
            >
              <ArrowDown className={cx("size-4 transition-transform", showRest && "rotate-180")} />
            </Button>
          )}
        </div>
      </div>
      {showRest && rest.length > 0 && (
        <div id={restId} className="flex flex-col items-start gap-2">
          {rest.map((action) => action("secondary"))}
        </div>
      )}
      {view && limit && <p className="text-small text-slate">{limit}</p>}
    </section>
  );
}

/** On a wider screen: the columns' names, each with the month's total. */
function Totals({ month, view }: { month: Month; view: MonthView | undefined }) {
  const today = useThisMonth();
  const totals = view ? planTotals(view) : null;
  return (
    <section
      aria-label={`Totals for ${monthName(month, today)}`}
      className={cx(widths, columns, leastWidth, "min-h-10 border-b border-edge bg-mist")}
    >
      <span aria-hidden="true" className={cx(fixedName, "flex items-end pb-0.5 text-small text-slate")}>
        Category
      </span>
      <ColumnTotal label="Assigned" amount={totals?.assigned ?? null} className={cx(cell.assigned, "pr-2")} />
      <ColumnTotal label="Spent" amount={totals?.spent ?? null} className={cell.spent} />
      <ColumnTotal label="Available" amount={totals?.available ?? null} className={cx(cell.available, "pr-2")} />
    </section>
  );
}

interface PlanBarProps {
  /** The end of the coin's section, which the bar stands in for once all of it has scrolled away. */
  end: RefObject<HTMLSpanElement | null>;
  month: Month;
  /** Undefined while the month loads. */
  view: MonthView | undefined;
  firstOver: MonthCategory | undefined;
  moveProps: MoveProps;
}

/** On a phone: the columns' names and the month's totals. It stays at the top, and holds the coin's amount once the coin has scrolled away. */
function PlanBar({ end, month, view, firstOver, moveProps }: PlanBarProps) {
  const formatMoney = useFormatMoney();
  const today = useThisMonth();
  const past = useScrolledPast(end);
  const totals = view ? planTotals(view) : null;
  const waiting = cents(view?.waiting ?? 0);
  const limit = useAssignLimit(month);
  const actions = limit ? null : moneyActions(waiting, firstOver, moveProps, formatMoney);
  // Totals are longer than the rows' amounts, which the columns go by. Long ones are smaller, to stay apart, and
  // sooner on a small phone.
  const longest = totals ? Math.max(...[totals.assigned, totals.available].map((a) => formatMoney(a).length)) : 0;
  const size =
    longest > "$99,999.99".length ? "text-small" : longest > "$9,999.99".length && "max-[22.5rem]:text-small";
  return (
    <section
      aria-label={`Totals for ${monthName(month, today)}`}
      data-plan-bar
      className={cx(
        "sticky top-[var(--status-bar,env(safe-area-inset-top))] z-20 -my-1 border-b bg-mist px-[14px] py-1 transition-colors",
        // Covers the strip under a phone's own status bar, where rows would otherwise show above this one.
        past
          ? "border-edge before:absolute before:inset-x-0 before:bottom-full before:h-[env(safe-area-inset-top)] before:bg-mist"
          : "border-transparent",
        widths,
        columns,
      )}
    >
      {past && (
        <div className={cx(cell.name, "flex min-w-0 animate-[rise_220ms_var(--ease-settle)] items-center gap-2.5")}>
          {view ? <CoinAmount amount={waiting} empty={view.empty} /> : <Blank className="w-20 text-subtitle" />}
          <span className="hidden flex-none @min-[820px]/plan:block">
            {(actions?.takeBack ?? actions?.assign ?? actions?.cover)?.("primary")}
          </span>
        </div>
      )}
      <ColumnTotal label="Assigned" amount={totals?.assigned ?? null} className={cx(cell.assigned, size, "pr-[7px]")} />
      <ColumnTotal label="Spent" amount={totals?.spent ?? null} className={cell.spent} />
      <ColumnTotal label="Available" amount={totals?.available ?? null} className={cx(cell.available, size, "pr-3")} />
    </section>
  );
}

type Group = MonthView["groups"][number];

/** A panel on a phone. On a wider screen it has no box of its own, and is one stretch of the table. */
const asTable = "max-sm:[--panel-x:14px] pt-1.5 pb-1.5 sm:rounded-none sm:bg-transparent sm:p-0";

interface GroupPanelProps {
  group: Group;
  /** The group with its hidden categories, for its totals and for moving up and down. */
  fullGroup: Group;
  groups: Group[];
  moveProps: MoveProps;
  actions: RowActions;
  onRenameGroup: () => void;
}

function GroupPanel({ group, fullGroup, groups, moveProps, actions, onRenameGroup }: GroupPanelProps) {
  const planId = actions.planId;
  const [adding, setAdding] = useState(false);
  const opener = useOpener(adding);
  const totals = categoryTotals(fullGroup.categories);
  const addLabel = `Add a category to ${group.name}`;
  return (
    <Panel
      aria-labelledby={groupHeading(group.id)}
      className={cx(asTable, group.hidden && !group.categories.some((c) => c.available < 0) && "opacity-70")}
    >
      <MenuArea
        isDisabled={group.system !== null}
        className={cx(columns, "min-h-11 text-slate sm:min-h-8 sm:border-t sm:border-edge sm:bg-chalk")}
      >
        {/* On a phone the name takes Assigned's place too, so most names fit; the bar still has the plan's total. */}
        <div className={cx(cell.name, fixedName, "flex min-w-0 items-center gap-1 max-sm:col-span-2")}>
          <h2
            id={groupHeading(group.id)}
            className="flex min-w-0 items-baseline font-display text-subtitle font-bold text-ink"
          >
            {group.system ? (
              group.name
            ) : (
              <MenuGroup
                value={{
                  group: fullGroup,
                  groups,
                  onRename: onRenameGroup,
                  onHide: () => actions.onHide({ groupId: group.id, categoryId: null }),
                }}
              >
                <GroupMenu planId={planId} name={group.name} />
              </MenuGroup>
            )}
            {group.hidden && <span className="ml-2 font-sans text-small font-semibold text-slate">Hidden</span>}
          </h2>
          {!group.system && group.categories.length > 0 && (
            <AddButton opener={opener} label={addLabel} setAdding={setAdding} />
          )}
        </div>
        {group.categories.length > 0 && (
          <>
            <GroupTotal label="Assigned" amount={totals.assigned} className={cx(cell.assigned, "pr-2 max-sm:hidden")} />
            <GroupTotal label="Spent" amount={totals.spent} className={cell.spent} />
            <GroupTotal label="Available" amount={totals.available} className={cx(cell.available, "pr-3 sm:pr-2")} />
          </>
        )}
      </MenuArea>
      {group.categories.map((category) => (
        <CategoryRow key={category.id} category={category} moveProps={moveProps} actions={actions} />
      ))}
      {group.categories.length === 0 && (
        <div className={cx("flex flex-wrap items-center gap-x-3 py-1.5 text-small text-slate sm:px-2.5", rowRule())}>
          {group.name} has no categories yet.
          {!group.system && !adding && (
            <Button ref={opener} saves variant="quiet" size="small" onPress={() => setAdding(true)}>
              {addLabel}
            </Button>
          )}
        </div>
      )}
      {adding && <AddCategory planId={planId} groupId={group.id} onClose={() => setAdding(false)} />}
    </Panel>
  );
}

/** The plus beside a group's name. It's the same every month, so changing month leaves it alone. */
const AddButton = memo(function AddButton({
  opener,
  label,
  setAdding,
}: {
  opener: RefObject<HTMLButtonElement | null>;
  label: string;
  setAdding: (adding: boolean) => void;
}) {
  return (
    <Button
      ref={opener}
      saves
      variant="quiet"
      size="small"
      aria-label={label}
      onPress={() => setAdding(true)}
      className="w-10 flex-none px-0! text-slate sm:min-h-6! sm:w-6"
    >
      <svg aria-hidden="true" viewBox="0 0 16 16" className="size-4">
        <path d="M8 3v10M3 8h10" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" />
      </svg>
    </Button>
  );
});

function AddCategory({ planId, groupId, onClose }: { planId: string; groupId: string; onClose: () => void }) {
  const create = useCreate(planId);
  return (
    <AddForm
      field="Category name"
      onAdd={(name) => create.category(groupId, name)}
      onClose={onClose}
      className="py-1.5 sm:px-2.5"
    />
  );
}

/** Quiet: the categories are what matters, and this only sums them up. */
function GroupTotal({ label, amount, className }: { label: string; amount: Cents; className: string }) {
  return (
    <span className={cx("text-right text-small text-slate", className)}>
      <span className="sr-only">{label}: </span>
      <CountedMoney amount={amount} />
    </span>
  );
}

/** The row of the category whose details are open, and its name, which has the mark. */
const openRow = "bg-approve";
const openName = "shadow-[inset_3px_0_0_var(--color-marigold)]";

interface CategoryRowProps {
  category: MonthCategory;
  moveProps: MoveProps;
  actions: RowActions;
}

function CategoryRow({ category, moveProps, actions }: CategoryRowProps) {
  const { planId, onAssign, onMenu, limit, waiting, details: beside } = actions;
  const open = beside?.openId === category.id;
  const available = cents(category.available);
  const overspent = available < 0;
  const request: MoveRequest = overspent
    ? { fixed: { kind: "category", category }, direction: "to", amount: negate(available) }
    : { fixed: { kind: "category", category }, direction: "from", amount: available };
  // A target is quiet: only how much is missing from one that isn't reached.
  const short = underTarget(category);
  const details = short > 0 || category.owed !== 0;
  /** Whether using a part of the row opens its details: any part once they have their room, and until then what isn't a control of its own. */
  const opens = (target: EventTarget) =>
    beside !== null &&
    (beside.always || beside.openId !== null || !(target instanceof Element && target.closest("a, button, input")));
  return (
    <div
      // A click anywhere in the row opens its details. Captured, since its buttons keep their clicks to themselves.
      onClickCapture={beside ? (e) => opens(e.target) && beside.onOpen(category.id) : undefined}
      onContextMenu={onRightClick((at) => onMenu(category, at))}
      // So does entering its Assigned field from the keyboard; open details follow the focus to any part of a row.
      onFocus={
        beside
          ? (e) =>
              (beside.openId || (beside.always && e.target instanceof HTMLInputElement)) && beside.onOpen(category.id)
          : undefined
      }
      className={cx(
        columns,
        "min-h-11 sm:min-h-7 sm:border-nav",
        rowRule(),
        open ? openRow : "sm:bg-mist sm:hover:bg-[color-mix(in_srgb,var(--color-raised)_50%,var(--color-mist))]",
        category.hidden && category.owed === 0 && !overspent && "opacity-70",
      )}
    >
      <span className={cx(nameAndDetails, open && openName)}>
        <span
          className={cx(
            cell.name,
            "flex min-w-0 items-baseline gap-2 max-sm:@container/name max-sm:items-center sm:pr-2",
            !details && "@min-[820px]/plan:col-span-2",
          )}
        >
          <RowName
            id={category.id}
            name={category.name}
            open={open}
            inSheet={beside === null}
            onOpen={beside?.onOpen ?? actions.onDetails}
          />
          {category.hidden && <span className="flex-none text-small font-semibold text-slate">Hidden</span>}
        </span>
        {details && (
          <span
            className={cx(
              cell.details,
              underName,
              "pointer-events-none flex min-w-0 items-center gap-x-3 text-small whitespace-nowrap text-slate max-sm:flex-wrap sm:pl-1.5 sm:@max-[500px]/plan:hidden",
            )}
          >
            {category.owed !== 0 && (
              <OwedLink
                planId={planId}
                category={category}
                spare={spareWords}
                className="pointer-events-auto max-sm:py-1.5"
              />
            )}
            {short > 0 && (
              <span className={cx(category.owed !== 0 && "hidden @min-[820px]/plan:inline")}>
                <Money amount={short} /> under<span className={spareWords}> target</span>
              </span>
            )}
          </span>
        )}
      </span>
      <AssignedField
        className={cell.assigned}
        categoryId={category.id}
        categoryName={category.name}
        assigned={cents(category.assigned)}
        onAssign={(amount) => onAssign(category, amount)}
        waiting={waiting}
        limit={limit}
      />
      <span className={cx(cell.spent, "text-right text-slate")}>
        <Money amount={negate(category.activity)} />
      </span>
      <RowMove value={{ request, ...moveProps }}>
        <RowAvailable off={limit !== null} />
      </RowMove>
    </div>
  );
}

interface RowNameProps {
  id: string;
  name: string;
  open: boolean;
  /** Whether the details open in a sheet over the plan, as on a phone. */
  inSheet: boolean;
  /** The same function from month to month, so the name isn't drawn again. */
  onOpen: (categoryId: string) => void;
}

/** A category's name, which opens its details. It's the same every month, so changing month leaves it alone. */
const RowName = memo(function RowName({ id, name, open, inSheet, onOpen }: RowNameProps) {
  if (!inSheet)
    return (
      <AriaButton
        id={nameId(id)}
        aria-expanded={open}
        aria-controls={open ? DETAILS : undefined}
        onPress={() => onOpen(id)}
        className={cx(nameButton, "font-medium")}
      >
        {name}
      </AriaButton>
    );
  return (
    // The whole height of the row opens it, and a long name takes two lines. Where the amounts leave names little
    // room, they're smaller, and a word that still doesn't fit is cut off instead of going on in the next line.
    <AriaButton
      id={nameId(id)}
      aria-haspopup="dialog"
      onPress={() => onOpen(id)}
      className={cx(nameButton, "flex min-h-11 w-full items-center leading-tight font-medium whitespace-normal")}
    >
      <span className="line-clamp-2 text-ellipsis @max-[88px]/name:text-small">{name}</span>
    </AriaButton>
  );
});

/** A row's Available, which moves its money. Only the amount in it is drawn again when the figures change (`MoveFromRow`). */
const RowAvailable = memo(function RowAvailable({ off }: { off: boolean }) {
  const readOnly = useReadOnly();
  return (
    <MoveFromRow>
      <AriaButton
        isDisabled={readOnly || off}
        className={cx(
          cell.available,
          slotWidth,
          "relative flex w-full items-center justify-self-end rounded-round max-sm:min-h-11 outline-none data-focus-visible:outline-2 data-focus-visible:outline-offset-2 data-focus-visible:outline-focus",
        )}
      >
        <AvailableAmount />
      </AriaButton>
    </MoveFromRow>
  );
});

/** The amount, and what the button around it does with it, for screen readers. */
function AvailableAmount() {
  const formatMoney = useFormatMoney();
  const fixed = useContext(RowMove)?.request.fixed;
  if (fixed?.kind !== "category") return null;
  const { name, available, funded } = fixed.category;
  return (
    <>
      <span className="sr-only">
        {`${name}: ${formatMoney(cents(available))} available. ${available < 0 ? `Cover ${name}` : `Move money from ${name}`}`}
      </span>
      <span aria-hidden="true" className="contents">
        <Slot size="row" available={cents(available)} funded={funded} />
      </span>
    </>
  );
}

/** All accounts with only what needs a category, in any month, as the count beside the link has them. */
const toCategorize = { view: "all" as const, categories: [NEEDS_CATEGORY] };

/** Whether this month has spending without a category, or money in from this month or before. They get a row of their own. */
const needsCategoryShown = (view: MonthView) => view.uncategorised !== 0 || view.uncategorisedAvailable > 0;

/**
 * What has no category yet (D19). Spending doesn't change "Waiting for a job" during the month, and what's left at
 * month end is taken from next month's. Money in, such as pay to approve, isn't there to spend until it's income, so
 * there's no Available, and with only money in there's no amount. The name is the tag a transaction without a category
 * has in Accounts. The amount isn't red, which would read as overspending.
 */
function NeedsCategory({ planId, view }: { planId: string; view: MonthView }) {
  if (!needsCategoryShown(view)) return null;
  const count = view.needCategory.count;
  return (
    <Panel aria-labelledby="needs-category" className={asTable}>
      <div className={cx(columns, "min-h-11 sm:min-h-8 sm:bg-mist sm:py-1")}>
        <div className={cx(nameAndDetails, "sm:flex-wrap sm:gap-x-4 @min-[820px]/plan:gap-x-0")}>
          <h2
            id="needs-category"
            className={cx(
              cell.name,
              "col-span-2 min-w-0 font-display text-subtitle font-bold max-sm:leading-[30px] @min-[820px]/plan:col-span-1",
            )}
          >
            <span className="rounded-tab bg-needs px-2 py-0.5 text-needs-text">Needs a category</span>
          </h2>
          {count > 0 && (
            <Link
              to="/plans/$planId/accounts"
              params={{ planId }}
              search={toCategorize}
              // Without room beside the name this has a line of its own: it's something to do, not a note.
              className={cx(
                "col-span-2 col-start-1 row-start-2 -mt-2 min-h-8 sm:mt-0 sm:min-h-6 @min-[820px]/plan:col-span-1 @min-[820px]/plan:col-start-2 @min-[820px]/plan:row-start-1",
                "flex items-center justify-self-start rounded-tab text-small whitespace-nowrap font-semibold underline underline-offset-2 outline-none focus-visible:outline-2 focus-visible:outline-focus",
              )}
            >
              Categorize {count}
              <span className="sm:@max-[500px]/plan:sr-only">&nbsp;{count === 1 ? "transaction" : "transactions"}</span>
            </Link>
          )}
        </div>
        {/* Without a Spent column, it's at the end of the row and says what it is. On a phone it's beside both lines. */}
        {view.uncategorised !== 0 && (
          <span
            className={cx(
              "col-span-2 col-start-2 row-start-1 text-right font-bold whitespace-nowrap max-sm:row-end-3 max-sm:pr-3",
              "sm:@min-[500px]/plan:col-span-1 sm:@min-[500px]/plan:col-start-3",
            )}
          >
            <Money amount={negate(cents(view.uncategorised))} />
            <span className="sm:@min-[500px]/plan:sr-only"> spent</span>
          </span>
        )}
      </div>
    </Panel>
  );
}

/** What's owed that can't be shown beside a category: its shared category has none here yet, or it has none itself. */
function OwedUnplaced({ planId, view }: { planId: string; view: MonthView }) {
  const link =
    "rounded-tab font-semibold underline underline-offset-2 outline-none focus-visible:outline-2 focus-visible:outline-focus";
  return view.owedUnplaced.map(({ sharedCategoryId, name, amount }) => (
    <p
      key={sharedCategoryId ?? "none"}
      className="flex flex-wrap items-baseline gap-x-3 px-3.5 py-1.5 text-small sm:px-2.5"
    >
      <span>
        {amount > 0 ? "You're owed" : "You owe"} <Money amount={cents(Math.abs(amount))} /> for{" "}
        {sharedCategoryId === null
          ? "shared transactions with no shared category yet."
          : `${name}, which has no category in this plan.`}
      </span>
      {sharedCategoryId === null ? (
        <Link to="/plans/$planId/settle" params={{ planId }} className={link}>
          Choose in Settle up
        </Link>
      ) : (
        <Link
          to="/plans/$planId/settings/$section"
          params={{ planId, section: "shared-expenses" }}
          hash="shared-categories"
          className={link}
        >
          Choose a category<span className="sr-only"> for {name}</span>
        </Link>
      )}
    </p>
  ));
}

/** "Add a group", which its name field takes the place of. */
function AddGroup({ planId }: { planId: string }) {
  const create = useCreate(planId);
  const [open, setOpen] = useState(false);
  const opener = useOpener(open);
  if (open) return <AddForm field="Group name" onAdd={(name) => create.group(name)} onClose={() => setOpen(false)} />;
  return (
    <Button
      ref={opener}
      saves
      variant="quiet"
      size="small"
      onPress={() => setOpen(true)}
      className="self-start text-slate"
    >
      Add a group
    </Button>
  );
}

/** Where the names haven't loaded either. */
const unnamed: { id: string; name: null; categories: { id: string; name: null }[] }[] = [4, 5].map((rows, i) => ({
  id: `loading-${i}`,
  name: null,
  categories: Array.from({ length: rows }, (_, j) => ({ id: `loading-${i}-${j}`, name: null })),
}));

/** The plan's rows while a month loads: laid out as they will be, with their names, so only the figures change when it arrives. */
function GroupsLoading({
  table,
  covered,
  groups = unnamed,
  openId,
}: {
  table: RefObject<HTMLDivElement | null>;
  covered: boolean;
  groups?: NamedGroup[] | typeof unnamed;
  openId: string | undefined;
}) {
  return (
    <Sideways table={table} covered={covered} role="group" aria-busy aria-label="Loading the plan">
      {groups.map((group) => (
        <Panel key={group.id} className={asTable}>
          <div className={cx(columns, "min-h-11 text-slate sm:min-h-8 sm:border-t sm:border-edge sm:bg-chalk")}>
            <h2
              className={cx(
                cell.name,
                fixedName,
                "flex min-w-0 items-center font-display text-subtitle font-bold text-ink max-sm:col-span-2",
              )}
            >
              <span className="truncate">{group.name ?? <Blank className="w-32" />}</span>
            </h2>
            {group.categories.length > 0 && (
              <>
                <span className={cx(cell.assigned, "pr-2 text-right text-small max-sm:hidden")}>
                  <Blank className="w-14" />
                </span>
                <span className={cx(cell.spent, "text-right text-small")}>
                  <Blank className="w-14" />
                </span>
                <span className={cx(cell.available, "pr-3 text-right text-small sm:pr-2")}>
                  <Blank className="w-14" />
                </span>
              </>
            )}
          </div>
          {group.categories.map((category) => (
            <div
              key={category.id}
              className={cx(
                columns,
                "min-h-11 sm:min-h-7 sm:border-nav",
                rowRule(),
                category.id === openId ? openRow : "sm:bg-mist",
              )}
            >
              <span
                className={cx(
                  cell.name,
                  fixedName,
                  "flex min-w-0 items-center font-medium sm:pr-2",
                  category.id === openId && openName,
                )}
              >
                <span className="truncate">{category.name ?? <Blank className="w-36" />}</span>
              </span>
              {/* The field and the slot, empty. */}
              <span
                aria-hidden="true"
                className={cx(cell.assigned, "h-[30px] rounded-tab border border-edge/60 bg-raised sm:h-[22px]")}
              />
              <span className={cx(cell.spent, "text-right")}>
                <Blank className="w-12" />
              </span>
              <SlotLoading className={cx(cell.available, slotWidth, "justify-self-end")} />
            </div>
          ))}
        </Panel>
      ))}
    </Sideways>
  );
}
