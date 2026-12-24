import type { Cents } from "../../domain/money";
import { useWide } from "../accounts/rows";
import { cx } from "../ui/cx";
import { Money } from "../ui/Money";
import { rowRule } from "../ui/Panel";
import type { CategoryTotals, TabTotals } from "./shares";

interface CategoryTableProps {
  totals: TabTotals;
  otherName: string;
  sharedName: Map<string, string>;
  /** Whether the items it takes the place of leave room for a button at the end (`ItemList`). */
  buttonRoom?: boolean;
}

const nameOf = (sharedName: Map<string, string>, id: string) => sharedName.get(id) ?? "A shared category";

/**
 * What each person paid in each shared category, your share of it, and what that does to the balance. Its rows
 * are as high as the items', and its last two columns end where theirs do, so it can take their place.
 */
export function CategoryTable({ totals, otherName, sharedName, buttonRoom = false }: CategoryTableProps) {
  const wide = useWide();
  if (!wide) return <PhoneList totals={totals} otherName={otherName} sharedName={sharedName} />;
  const end = buttonRoom && "pr-[66px]";
  const heading = "h-7 pl-2.5 text-right font-normal";
  const figures = (t: CategoryTotals) => (
    <>
      <Figure amount={t.paid} />
      <Figure amount={t.otherPaid} />
      <Figure amount={t.share} />
      <td className={cx("pl-2.5 text-right font-semibold", end)}>
        <Money amount={t.owedToMe} tone="signed" />
      </td>
    </>
  );
  return (
    <table className="w-full table-fixed">
      <caption className="sr-only">By shared category</caption>
      <thead className="text-small text-slate">
        <tr>
          <th className="h-7 text-left font-normal">Category</th>
          <th className={cx(heading, "w-[102px] roomy:w-[120px]")}>You paid</th>
          <th className={cx(heading, "w-[102px] truncate roomy:w-[120px]")}>{otherName} paid</th>
          <th className={cx(heading, "w-[102px] roomy:w-[120px]")}>Your share</th>
          <th className={cx(heading, buttonRoom ? "w-[168px] roomy:w-[200px]" : "w-[102px] roomy:w-[134px]", end)}>
            Balance
          </th>
        </tr>
      </thead>
      <tbody>
        {totals.categories.map((c) => (
          <tr key={c.categoryId} className="border-t border-rule">
            <td className="h-7 truncate">{nameOf(sharedName, c.categoryId)}</td>
            {figures(c)}
          </tr>
        ))}
        {totals.categories.length > 1 && (
          <tr className="border-t border-edge">
            <td className="h-7">Total</td>
            {figures(totals)}
          </tr>
        )}
      </tbody>
    </table>
  );
}

/** An amount in the table. Nothing paid is a quiet dash, so who paid for what stands out. */
function Figure({ amount }: { amount: Cents }) {
  return (
    <td className="pl-2.5 text-right">
      {amount === 0 ? (
        <span className="text-slate">
          <span aria-hidden="true">–</span>
          <span className="sr-only">
            <Money amount={amount} />
          </span>
        </span>
      ) : (
        <Money amount={amount} />
      )}
    </td>
  );
}

/** On a phone each category is a row like an item's: its balance at the end, and what makes it up under its name. */
function PhoneList({ totals, otherName, sharedName }: Omit<CategoryTableProps, "buttonRoom">) {
  const row = (name: string, t: CategoryTotals) => (
    <>
      <div className="min-w-0 flex-1">
        <p className="truncate font-semibold">{name}</p>
        <p className="text-small text-slate">
          {t.paid !== 0 && (
            <>
              You paid <Money amount={t.paid} />
            </>
          )}
          {t.paid !== 0 && t.otherPaid !== 0 && ", "}
          {t.otherPaid !== 0 && (
            <>
              {otherName} paid <Money amount={t.otherPaid} />
            </>
          )}
        </p>
      </div>
      <div className="flex-none text-right">
        <span className="sr-only">Balance </span>
        <Money amount={t.owedToMe} tone="signed" className="font-semibold" />
        <p className="text-small text-slate">
          Your share <Money amount={t.share} />
        </p>
      </div>
    </>
  );
  const line = "flex min-h-[60px] items-center gap-2.5 py-2";
  return (
    <ul aria-label="By shared category">
      {totals.categories.map((c) => (
        <li key={c.categoryId} className={cx(line, rowRule())}>
          {row(nameOf(sharedName, c.categoryId), c)}
        </li>
      ))}
      {totals.categories.length > 1 && <li className={cx(line, "border-t border-edge")}>{row("Total", totals)}</li>}
    </ul>
  );
}
