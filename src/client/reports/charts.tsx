/**
 * The reports' charts, drawn with Recharts (technical design §13). Thin marks with 4 px rounded data
 * ends, a panel-coloured gap between stacked fills, a hairline grid with a zero line, a legend for two
 * or more series, and one tooltip style. Every chart sits above its table, which carries the same
 * numbers for screen readers and covers light mode's paler series colours. Ranked figures (spending by
 * category, income by payee) are a list instead: `RankedList`.
 */
import { type ReactElement, type ReactNode, useId, useState } from "react";
import {
  Area,
  AreaChart,
  Bar,
  BarChart,
  CartesianGrid,
  ComposedChart,
  Line,
  ReferenceLine,
  ResponsiveContainer,
  Tooltip,
  usePlotArea,
  useYAxisScale,
  XAxis,
  YAxis,
} from "recharts";
import { cents, type CurrencyCode, formatMoney, minorUnits } from "../../domain/money";
import { amountTicks, monthTicks, stackToTotal } from "../lib/chartTicks";
import { cx } from "../ui/cx";

export const SERIES = [1, 2, 3, 4, 5, 6, 7, 8].map((n) => `var(--color-series-${n})`);
/** The colour of a chart with one series, where there's nothing to tell apart. */
export const SINGLE = "var(--color-chart-single)";
export const OTHER = "var(--color-series-other)";
/** Income in the green that money in has everywhere, and spending in a neutral: neither is a warning. */
export const INCOME = SINGLE;
export const SPENDING = "var(--color-chart-spending)";
const INK = "var(--color-ink)";
const GRID = "var(--color-chart-grid)";
const AXIS = "var(--color-chart-axis)";
const SURFACE = "var(--color-chalk)";

/** Short amounts for an axis: $1.2K, $34K, $1.5M. */
export function compactMoney(amount: number, currency: CurrencyCode): string {
  return new Intl.NumberFormat("en-CA", {
    style: "currency",
    currency,
    currencyDisplay: "narrowSymbol",
    notation: "compact",
    maximumFractionDigits: 1,
  }).format(amount / 10 ** minorUnits(currency));
}

const tick = { fill: "var(--color-slate)", fontSize: 11 };

export function Legend({ items }: { items: { name: string; color: string; kind?: "box" | "line" | "scale" }[] }) {
  return (
    <ul className="flex flex-wrap gap-x-4 gap-y-1 text-small text-slate" aria-label="Legend">
      {items.map((item) => (
        <li key={item.name} className="flex items-center gap-1.5">
          <span
            aria-hidden="true"
            className={cx(
              "inline-block flex-none",
              item.kind === "line"
                ? "h-0.5 w-3.5 rounded-full"
                : item.kind === "scale"
                  ? "h-2.5 w-7 rounded-[3px]"
                  : "size-2.5 rounded-[3px]",
            )}
            style={{ background: item.color }}
          />
          {item.name}
        </li>
      ))}
    </ul>
  );
}

/** The legend of a stack, which also picks out one series: pointing at a name or tabbing to it fades the rest, and pressing it keeps them faded. */
export function SeriesLegend({ series, onPick }: { series: Series[]; onPick: (id: string | null) => void }) {
  const [kept, setKept] = useState<string | null>(null);
  return (
    <ul className="-mx-1.5 flex flex-wrap gap-x-1 gap-y-1 text-small text-slate" aria-label="Legend">
      {series.map((s) => (
        <li key={s.id}>
          <button
            type="button"
            aria-pressed={kept === s.id}
            onPointerEnter={() => onPick(s.id)}
            onPointerLeave={() => onPick(kept)}
            onFocus={() => onPick(s.id)}
            onBlur={() => onPick(kept)}
            onClick={() => {
              const next = kept === s.id ? null : s.id;
              setKept(next);
              onPick(next);
            }}
            className={cx(
              "flex cursor-default items-center gap-1.5 rounded-tab px-1.5 py-0.5 outline-none hover:text-ink focus-visible:outline-2 focus-visible:outline-focus",
              kept === s.id && "bg-raised font-semibold text-ink",
            )}
          >
            <span aria-hidden="true" className="size-2.5 flex-none rounded-[3px]" style={{ background: s.color }} />
            {s.name}
          </button>
        </li>
      ))}
    </ul>
  );
}

interface TipRow {
  name: string;
  value: number;
  color?: string | undefined;
  strong?: boolean;
  signed?: boolean;
}

function TipBox({ title, rows, currency }: { title: ReactNode; rows: TipRow[]; currency: CurrencyCode }) {
  return (
    <div className="w-[230px] rounded-control bg-night px-3 py-2 text-small text-on-night shadow-pop">
      <p className="mb-1 font-semibold">{title}</p>
      {rows.map((row) => (
        <div key={row.name} className={cx("flex items-center gap-2", row.strong && "font-semibold")}>
          {row.color && (
            <span aria-hidden="true" className="size-2 flex-none rounded-[2px]" style={{ background: row.color }} />
          )}
          <span className="min-w-0 flex-1 truncate">{row.name}</span>
          <span className="tabular">
            {formatMoney(cents(row.value), currency, row.signed ? { sign: "always" } : {})}
          </span>
        </div>
      ))}
    </div>
  );
}

export interface Series {
  id: string;
  name: string;
  color: string;
}

/** One row per month: `month` and a value in cents for each series id. */
export type MonthRow = { month: string } & Record<string, number | string>;

/**
 * A chart as wide as its panel, and shorter on a phone, so it fits on the screen with its legend. The name of a month
 * at the very end can reach a little past the chart, into the panel's own margin.
 */
function ChartBox({ children }: { children: ReactElement }) {
  return (
    <div className="h-[280px] sm:h-[400px] [&_.recharts-surface]:overflow-visible">
      <ResponsiveContainer width="100%" height="100%">
        {children}
      </ResponsiveContainer>
    </div>
  );
}

/** The amounts beside a chart whose values go from `low` to `high`. */
const yAxisProps = (currency: CurrencyCode, { low, high }: { low: number; high: number }) => {
  const unit = 10 ** minorUnits(currency);
  const ticks = amountTicks(low, high, unit);
  return {
    tick,
    ticks,
    // With nothing to show, the only amount is zero, along the bottom.
    domain: [ticks[0]!, ticks.length > 1 ? ticks.at(-1)! : unit],
    interval: 0,
    tickFormatter: (v: number) => compactMoney(v, currency),
    axisLine: false,
    tickLine: false,
    width: 56,
  };
};

/** About how wide a character is in an axis's text, and the least room between two months. */
const CHARACTER = 5.5;
const MONTH_GAP = 8;

/** The months under a chart, as many as fit with even steps between them. */
function MonthAxis({ data, monthLabel }: { data: { month: string }[]; monthLabel: (m: string) => string }) {
  const width = usePlotArea()?.width ?? 0;
  const months = data.map((d) => d.month);
  const longest = Math.max(0, ...months.map((m) => monthLabel(m).length));
  return (
    <XAxis
      dataKey="month"
      tick={tick}
      ticks={monthTicks(months, width, longest * CHARACTER + MONTH_GAP)}
      interval={0}
      tickFormatter={monthLabel}
      axisLine={false}
      tickLine={false}
    />
  );
}
const margin = { top: 8, right: 8, bottom: 0, left: 0 };

/**
 * Spending each month by category. Up to two years, stacked columns; longer, stacked areas, which read
 * better than a hundred thin columns. A month's stack ends at its total, so refunds are taken off the top
 * (`stackToTotal`). Hovering a month lists every series as it is, and the total.
 * With one `picked` in the legend, the rest fade. `average` is a dashed line across the months.
 */
export function StackedByMonth({
  data,
  series,
  picked,
  average,
  monthLabel,
  fullMonth,
  currency,
  label,
}: {
  data: MonthRow[];
  series: Series[];
  picked: string | null;
  average?: number | undefined;
  monthLabel: (m: string) => string;
  fullMonth: (m: string) => string;
  currency: CurrencyCode;
  label: string;
}) {
  const faded = (id: string) => picked !== null && picked !== id && series.some((s) => s.id === picked);
  const stacks = data.map((row) => stackToTotal(series.map((s) => Number(row[s.id]))));
  const drawn = data.map(({ month }, i) => ({
    month,
    ...Object.fromEntries(series.map((s, j) => [s.id, stacks[i]![j]!])),
  }));
  const totals = stacks.map((values) => values.reduce((sum, value) => sum + value, 0));
  const reach = { low: Math.min(0, ...totals), high: Math.max(0, ...totals) };
  const room = average === undefined ? margin : { ...margin, right: 60 };
  const averageLine = average !== undefined && (
    <ReferenceLine
      y={average}
      stroke={INK}
      strokeDasharray="5 4"
      label={{ value: "Average", position: "right", fill: "var(--color-slate)", fontSize: 11 }}
    />
  );
  const tooltip = (
    <Tooltip
      cursor={{ fill: INK, fillOpacity: 0.05, stroke: AXIS }}
      content={({ active, label: month }) => {
        const row = data.find((d) => d.month === month);
        if (!active || !row) return null;
        const rows = [...series]
          .reverse()
          .filter((s) => Number(row[s.id]) !== 0)
          .map((s) => ({ name: s.name, value: Number(row[s.id]), color: s.color }));
        const total = series.reduce((t, s) => t + Number(row[s.id]), 0);
        return (
          <TipBox
            title={fullMonth(String(month))}
            rows={[...rows, ...(series.length > 1 ? [{ name: "Total", value: total, strong: true }] : [])]}
            currency={currency}
          />
        );
      }}
    />
  );
  return (
    <ChartBox>
      {data.length > 24 ? (
        <AreaChart data={drawn} margin={room} accessibilityLayer title={label}>
          <CartesianGrid vertical={false} stroke={GRID} />
          <MonthAxis data={data} monthLabel={monthLabel} />
          <YAxis {...yAxisProps(currency, reach)} />
          <ReferenceLine y={0} stroke={AXIS} />
          {tooltip}
          {series.map((s) => (
            <Area
              key={s.id}
              dataKey={s.id}
              name={s.name}
              stackId="all"
              type="monotone"
              stroke={s.color}
              strokeWidth={1.5}
              strokeOpacity={faded(s.id) ? 0.2 : 1}
              fill={s.color}
              fillOpacity={faded(s.id) ? 0.15 : 0.85}
              isAnimationActive={false}
            />
          ))}
          {averageLine}
        </AreaChart>
      ) : (
        <BarChart data={drawn} margin={room} barCategoryGap="28%" accessibilityLayer title={label}>
          <CartesianGrid vertical={false} stroke={GRID} />
          <MonthAxis data={data} monthLabel={monthLabel} />
          <YAxis {...yAxisProps(currency, reach)} />
          <ReferenceLine y={0} stroke={AXIS} />
          {tooltip}
          {series.map((s, i) => (
            <Bar
              key={s.id}
              dataKey={s.id}
              name={s.name}
              stackId="all"
              fill={s.color}
              fillOpacity={faded(s.id) ? 0.2 : 1}
              stroke={SURFACE}
              strokeWidth={1.5}
              maxBarSize={48}
              radius={i === series.length - 1 ? [4, 4, 0, 0] : 0}
              isAnimationActive={false}
            />
          ))}
          {averageLine}
        </BarChart>
      )}
    </ChartBox>
  );
}

/** Income and spending side by side each month, with the net as a line on the same axis. */
export function IncomeSpending({
  data,
  monthLabel,
  fullMonth,
  currency,
  label,
}: {
  data: { month: string; income: number; spending: number; net: number }[];
  monthLabel: (m: string) => string;
  fullMonth: (m: string) => string;
  currency: CurrencyCode;
  label: string;
}) {
  const amounts = data.flatMap((d) => [d.income, d.spending, d.net]);
  const reach = { low: Math.min(0, ...amounts), high: Math.max(0, ...amounts) };
  return (
    <ChartBox>
      <ComposedChart data={data} margin={margin} barGap={2} barCategoryGap="24%" accessibilityLayer title={label}>
        <CartesianGrid vertical={false} stroke={GRID} />
        <MonthAxis data={data} monthLabel={monthLabel} />
        <YAxis {...yAxisProps(currency, reach)} />
        <ReferenceLine y={0} stroke={AXIS} />
        <Tooltip
          cursor={{ fill: INK, fillOpacity: 0.05 }}
          content={({ active, label: month }) => {
            const row = data.find((d) => d.month === month);
            if (!active || !row) return null;
            return (
              <TipBox
                title={fullMonth(String(month))}
                rows={[
                  { name: "Income", value: row.income, color: INCOME },
                  { name: "Spending", value: row.spending, color: SPENDING },
                  { name: "Net", value: row.net, strong: true, signed: true },
                ]}
                currency={currency}
              />
            );
          }}
        />
        <Bar
          dataKey="income"
          name="Income"
          fill={INCOME}
          radius={[4, 4, 0, 0]}
          maxBarSize={32}
          isAnimationActive={false}
        />
        <Bar
          dataKey="spending"
          name="Spending"
          fill={SPENDING}
          radius={[4, 4, 0, 0]}
          maxBarSize={32}
          isAnimationActive={false}
        />
        <Line
          dataKey="net"
          name="Net"
          stroke={INK}
          strokeWidth={2}
          dot={{ r: 3.5, fill: INK, stroke: SURFACE, strokeWidth: 2 }}
          activeDot={{ r: 5 }}
          isAnimationActive={false}
        />
      </ComposedChart>
    </ChartBox>
  );
}

/** A net worth colour near zero: the same hue, mostly faded into the panel. */
const pale = (color: string) => `color-mix(in oklab, ${color} 30%, ${SURFACE})`;
/** The net worth colours for a legend, from a little to a lot. */
export const ASSETS_SCALE = `linear-gradient(to right, ${pale(SERIES[0]!)}, ${SERIES[0]})`;
export const DEBTS_SCALE = `linear-gradient(to right, ${pale(SERIES[7]!)}, ${SERIES[7]})`;

/**
 * A fill that goes from pale at zero to the full colour at `peak`. It's fixed to the axis rather than to
 * each column, so a colour means the same amount in every month and only the largest gets the full one.
 */
function AmountGradient({ id, color, peak }: { id: string; color: string; peak: number }) {
  const scale = useYAxisScale();
  const zero = scale?.(0);
  const end = scale?.(peak);
  if (zero === undefined || end === undefined) return null;
  return (
    <defs>
      <linearGradient id={id} gradientUnits="userSpaceOnUse" x1={0} x2={0} y1={zero} y2={end}>
        <stop offset="0%" style={{ stopColor: pale(color) }} />
        <stop offset="100%" style={{ stopColor: color }} />
      </linearGradient>
    </defs>
  );
}

/**
 * Each month's end: assets as a column above zero and debts below it, in one column so they read as a
 * pair, with net worth as the line across them. The more of either, the stronger its colour; each has its
 * own scale, so debts much smaller than the assets still show theirs. `endOf` names the day a month's figures are from.
 */
export function NetWorth({
  data,
  monthLabel,
  endOf,
  currency,
  label,
}: {
  data: { month: string; assets: number; debts: number; net: number }[];
  monthLabel: (m: string) => string;
  endOf: (m: string) => string;
  currency: CurrencyCode;
  label: string;
}) {
  const id = useId();
  const assetsFill = `${id}-assets`;
  const debtsFill = `${id}-debts`;
  // Net worth is always between the two.
  const reach = { low: Math.min(0, ...data.map((d) => d.debts)), high: Math.max(0, ...data.map((d) => d.assets)) };
  return (
    <ChartBox>
      <ComposedChart
        data={data}
        margin={margin}
        stackOffset="sign"
        barCategoryGap="28%"
        accessibilityLayer
        title={label}
      >
        <AmountGradient id={assetsFill} color={SERIES[0]!} peak={reach.high} />
        <AmountGradient id={debtsFill} color={SERIES[7]!} peak={reach.low} />
        <CartesianGrid vertical={false} stroke={GRID} />
        <MonthAxis data={data} monthLabel={monthLabel} />
        <YAxis {...yAxisProps(currency, reach)} />
        <ReferenceLine y={0} stroke={AXIS} />
        <Tooltip
          cursor={{ fill: INK, fillOpacity: 0.05 }}
          content={({ active, label: month }) => {
            const row = data.find((d) => d.month === month);
            if (!active || !row) return null;
            return (
              <TipBox
                title={endOf(String(month))}
                rows={[
                  { name: "Assets", value: row.assets, color: SERIES[0] },
                  { name: "Debts", value: row.debts, color: SERIES[7] },
                  { name: "Net worth", value: row.net, strong: true },
                ]}
                currency={currency}
              />
            );
          }}
        />
        <Bar
          dataKey="assets"
          name="Assets"
          stackId="worth"
          fill={`url(#${assetsFill})`}
          radius={[4, 4, 0, 0]}
          maxBarSize={48}
          isAnimationActive={false}
        />
        <Bar
          dataKey="debts"
          name="Debts"
          stackId="worth"
          fill={`url(#${debtsFill})`}
          radius={[4, 4, 0, 0]}
          maxBarSize={48}
          isAnimationActive={false}
        />
        <Line
          dataKey="net"
          name="Net worth"
          type="linear"
          stroke={INK}
          strokeWidth={2}
          dot={{ r: 3.5, fill: INK, stroke: SURFACE, strokeWidth: 2 }}
          activeDot={{ r: 5, fill: INK, stroke: SURFACE, strokeWidth: 2 }}
          isAnimationActive={false}
        />
      </ComposedChart>
    </ChartBox>
  );
}
