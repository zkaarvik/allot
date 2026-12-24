/**
 * Importing a bank file into one account (product plan §5.6): a CSV with its columns set (remembered
 * for the account), or an OFX or QFX statement. The browser reads the file; the server applies it like
 * a bank page, so what's already in the account is left out and the rest waits to be approved.
 */
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { plural } from "../../domain/words";
import { errorMessage } from "../lib/errorMessage";
import { useCurrency } from "../lib/planSettings";
import { useMemo, useState } from "react";
import {
  Button as AriaButton,
  DropZone,
  FileTrigger,
  Label,
  ListBox,
  ListBoxItem,
  Select,
  SelectValue,
  Text,
} from "react-aria-components";
import {
  type CsvMapping,
  type DateOrder,
  decodeFile,
  fileParts,
  guessDateOrder,
  guessMapping,
  isOfx,
  type OfxAccount,
  type ParsedFile,
  parseCsv,
  parseDate,
  parseOfx,
  readCsv,
} from "../../domain/bank/file";
import { MAX_PUSH_TRANSACTIONS } from "../../domain/bank/types";
import { dayLabel } from "../../domain/dates";
import { cents } from "../../domain/money";
import { call } from "../lib/api";
import { planApi, planKeys, useUndo } from "../lib/plan";
import { rememberChange } from "../lib/undoKey";
import { useToday } from "../lib/thisMonth";
import { showToast } from "../lib/toast";
import { Button } from "../ui/Button";
import { Checkbox } from "../ui/Checkbox";
import { cx } from "../ui/cx";
import { AppDialog } from "../ui/Dialog";
import { Money } from "../ui/Money";
import { Popover } from "../ui/Popover";
import { inputClass, labelClass } from "../ui/fieldStyles";

type Chosen =
  | { kind: "csv"; name: string; rows: string[][] }
  | { kind: "ofx"; name: string; accounts: OfxAccount[] }
  | { kind: "unreadable"; name: string; message: string };

const MAX_FILE_BYTES = 20 * 1024 * 1024;

export function FileImportDialog({
  planId,
  account,
  isOpen,
  onClose,
}: {
  planId: string;
  account: { id: string; name: string };
  isOpen: boolean;
  onClose: () => void;
}) {
  return (
    <AppDialog isOpen={isOpen} onClose={onClose} title={`Import a bank file into ${account.name}`} size="large">
      {isOpen && <FileImport planId={planId} account={account} onClose={onClose} />}
    </AppDialog>
  );
}

function FileImport({
  planId,
  account,
  onClose,
}: {
  planId: string;
  account: { id: string; name: string };
  onClose: () => void;
}) {
  const currency = useCurrency();
  const saved = useQuery({
    queryKey: ["plan", planId, "file-mapping", account.id],
    queryFn: () => call(planApi.import.file[":accountId"].$get({ param: { planId, accountId: account.id } })),
  });
  const [chosen, setChosen] = useState<Chosen | null>(null);
  const [done, setDone] = useState<Done | null>(null);

  async function choose(file: File | undefined) {
    if (!file) return;
    if (file.size > MAX_FILE_BYTES)
      return setChosen({
        kind: "unreadable",
        name: file.name,
        message: "The file is larger than 20 MB. Export a shorter date range.",
      });
    const text = decodeFile(new Uint8Array(await file.arrayBuffer()));
    if (isOfx(text)) {
      const accounts = parseOfx(text, currency).filter(
        (a) => a.file.transactions.length > 0 || a.file.problems.length > 0,
      );
      return setChosen(
        accounts.length > 0
          ? { kind: "ofx", name: file.name, accounts }
          : { kind: "unreadable", name: file.name, message: "The file has no transactions." },
      );
    }
    const rows = parseCsv(text);
    if (rows.length === 0 || Math.max(...rows.map((r) => r.length)) < 2) {
      return setChosen({
        kind: "unreadable",
        name: file.name,
        message: "This doesn't look like a CSV, OFX or QFX file from a bank.",
      });
    }
    setChosen({ kind: "csv", name: file.name, rows });
  }

  if (done) return <LeftOutStep {...done} planId={planId} account={account} onClose={onClose} />;

  return (
    <div className="flex flex-col gap-4">
      <DropZone
        getDropOperation={() => "copy"}
        onDrop={(event) => {
          const item = event.items.find((i) => i.kind === "file");
          if (item?.kind === "file") void item.getFile().then(choose);
        }}
        className={cx(
          "flex flex-col items-start gap-3 rounded-control border-2 border-dashed border-edge px-4 py-3 outline-none sm:flex-row sm:items-center",
          "data-drop-target:border-ink data-drop-target:bg-raised data-focus-visible:outline-2 data-focus-visible:outline-focus",
        )}
      >
        <FileTrigger
          acceptedFileTypes={[".csv", ".ofx", ".qfx", ".txt", "text/csv"]}
          onSelect={(files) => void choose(files?.[0] ?? undefined)}
        >
          <Button variant={chosen ? "secondary" : "primary"}>{chosen ? "Choose another file" : "Choose a file"}</Button>
        </FileTrigger>
        <Text slot="label" className="text-small text-slate">
          {chosen ? chosen.name : "Or drop a CSV, OFX or QFX file from your bank here."}
        </Text>
      </DropZone>

      {chosen?.kind === "unreadable" && (
        <p role="alert" className="text-negative">
          {chosen.message}
        </p>
      )}
      {chosen?.kind === "csv" && saved.isSuccess && (
        <CsvStep
          key={chosen.name}
          rows={chosen.rows}
          saved={saved.data.mapping}
          planId={planId}
          account={account}
          onLeftOut={setDone}
          onClose={onClose}
        />
      )}
      {chosen?.kind === "ofx" && (
        <OfxStep
          key={chosen.name}
          accounts={chosen.accounts}
          planId={planId}
          account={account}
          onLeftOut={setDone}
          onClose={onClose}
        />
      )}
      {!chosen && (
        <div className="flex justify-end">
          <Button onPress={onClose}>Close</Button>
        </div>
      )}
    </div>
  );
}

// ── CSV columns ───────────────────────────────────────────────────────────────

/** The saved mapping when it fits this file's columns, else a guess, else a plain start. */
function startMapping(rows: string[][], saved: CsvMapping | null, currency: string): CsvMapping {
  const width = Math.max(...rows.map((r) => r.length));
  const columns = saved
    ? [
        saved.date,
        ...saved.description,
        ...(saved.amount.kind === "one" ? [saved.amount.column] : [saved.amount.out, saved.amount.in]),
      ]
    : [];
  if (saved && columns.every((c) => c < width)) return saved;
  return (
    guessMapping(rows, currency) ?? {
      hasHeader: false,
      date: 0,
      dateOrder: "mdy",
      description: [1],
      amount: { kind: "one", column: Math.min(2, width - 1), flip: false },
    }
  );
}

function CsvStep({
  rows,
  saved,
  planId,
  account,
  onLeftOut,
  onClose,
}: {
  rows: string[][];
  saved: CsvMapping | null;
  planId: string;
  account: { id: string; name: string };
  onLeftOut: (done: Done) => void;
  onClose: () => void;
}) {
  const currency = useCurrency();
  const [mapping, setMapping] = useState(() => startMapping(rows, saved, currency));
  const width = Math.max(...rows.map((r) => r.length));
  const columnNames = [...Array(width).keys()].map((i) => {
    const name = mapping.hasHeader ? rows[0]?.[i] : undefined;
    const sample = rows[mapping.hasHeader ? 1 : 0]?.[i];
    return { id: String(i), name: `Column ${i + 1}${name ? `: ${name}` : sample ? ` (${sample.slice(0, 24)})` : ""}` };
  });
  const file = useMemo(() => readCsv(rows, mapping, currency), [rows, mapping, currency]);
  const dateValues = rows.slice(mapping.hasHeader ? 1 : 0).map((r) => r[mapping.date] ?? "");
  const ambiguous = guessDateOrder(dateValues.filter((v) => parseDate(v, "mdy") ?? parseDate(v, "dmy"))).ambiguous;
  const set = (change: Partial<CsvMapping>) => setMapping((m) => ({ ...m, ...change }));

  return (
    <>
      <section aria-label="Columns" className="grid gap-3 sm:grid-cols-2">
        <Checkbox isSelected={mapping.hasHeader} onChange={(hasHeader) => set({ hasHeader })} className="sm:col-span-2">
          The first row names the columns
        </Checkbox>
        <Choice
          label="Date"
          options={columnNames}
          value={String(mapping.date)}
          onChange={(v) => set({ date: Number(v) })}
        />
        <Choice
          label="Dates are written"
          options={[
            { id: "mdy", name: "Month first (12/31/2026)" },
            { id: "dmy", name: "Day first (31/12/2026)" },
            { id: "ymd", name: "Year first (2026-12-31)" },
          ]}
          value={mapping.dateOrder}
          onChange={(v) => set({ dateOrder: v as DateOrder })}
          note={ambiguous ? "Either order reads these dates. Check the preview." : undefined}
        />
        <Choice
          label="Description"
          options={columnNames}
          value={String(mapping.description[0])}
          onChange={(v) => set({ description: [Number(v), ...mapping.description.slice(1)] })}
        />
        <Choice
          label="More description (optional)"
          options={[{ id: "none", name: "None" }, ...columnNames]}
          value={mapping.description[1] === undefined ? "none" : String(mapping.description[1])}
          onChange={(v) =>
            set({ description: v === "none" ? [mapping.description[0]!] : [mapping.description[0]!, Number(v)] })
          }
        />
        <Choice
          label="Amounts"
          options={[
            { id: "one", name: "One column" },
            { id: "two", name: "Money out and money in" },
          ]}
          value={mapping.amount.kind}
          onChange={(v) =>
            set({
              amount:
                v === "one"
                  ? {
                      kind: "one",
                      column: mapping.amount.kind === "two" ? mapping.amount.out : mapping.amount.column,
                      flip: false,
                    }
                  : {
                      kind: "two",
                      out: mapping.amount.kind === "one" ? mapping.amount.column : 0,
                      in: Math.min((mapping.amount.kind === "one" ? mapping.amount.column : 0) + 1, width - 1),
                    },
            })
          }
        />
        {mapping.amount.kind === "one" ? (
          <div className="flex flex-col gap-2">
            <Choice
              label="Amount"
              options={columnNames}
              value={String(mapping.amount.column)}
              onChange={(v) => set({ amount: { ...mapping.amount, column: Number(v) } as CsvMapping["amount"] })}
            />
            <Checkbox
              isSelected={mapping.amount.flip}
              onChange={(flip) => set({ amount: { ...mapping.amount, flip } as CsvMapping["amount"] })}
            >
              Spending is a positive number in this file
            </Checkbox>
          </div>
        ) : (
          <div className="grid grid-cols-2 gap-2">
            <Choice
              label="Money out"
              options={columnNames}
              value={String(mapping.amount.out)}
              onChange={(v) => set({ amount: { ...mapping.amount, out: Number(v) } as CsvMapping["amount"] })}
            />
            <Choice
              label="Money in"
              options={columnNames}
              value={String(mapping.amount.in)}
              onChange={(v) => set({ amount: { ...mapping.amount, in: Number(v) } as CsvMapping["amount"] })}
            />
          </div>
        )}
      </section>
      <Preview
        file={file}
        planId={planId}
        account={account}
        mapping={mapping}
        onLeftOut={onLeftOut}
        onClose={onClose}
      />
    </>
  );
}

// ── OFX and QFX ───────────────────────────────────────────────────────────────

function OfxStep({
  accounts,
  planId,
  account,
  onLeftOut,
  onClose,
}: {
  accounts: OfxAccount[];
  planId: string;
  account: { id: string; name: string };
  onLeftOut: (done: Done) => void;
  onClose: () => void;
}) {
  const [index, setIndex] = useState(0);
  const statement = accounts[index]!;
  return (
    <>
      {accounts.length > 1 && (
        <Choice
          label="The file has more than one account. Import"
          options={accounts.map((a, i) => ({
            id: String(i),
            name: `${a.kind === "card" ? "Card" : "Account"} ending in ${a.mask} (${a.file.transactions.length} transactions)`,
          }))}
          value={String(index)}
          onChange={(v) => setIndex(Number(v))}
        />
      )}
      <Preview
        key={index}
        file={statement.file}
        planId={planId}
        account={account}
        onLeftOut={onLeftOut}
        onClose={onClose}
      />
    </>
  );
}

// ── Preview and import ────────────────────────────────────────────────────────

const dateFormat = new Intl.DateTimeFormat("en-CA", {
  month: "short",
  day: "numeric",
  year: "numeric",
  timeZone: "UTC",
});
const showDate = (date: string) => dateFormat.format(new Date(`${date}T00:00:00Z`));

type Totals = { inserted: number; matched: number; duplicates: number; beforeStart: number };
/** A row left out for being like a transaction from another day, and that transaction. */
type LeftOut = { row: ParsedFile["transactions"][number]; date: string; payee: string | null };
/** An import that left some out, for the person to look at. */
type Done = { leftOut: LeftOut[]; summary: string };
type Progress =
  | { status: "idle" }
  | { status: "sending"; done: number }
  | { status: "failed"; done: number; message: string };

function Preview({
  file,
  planId,
  account,
  mapping,
  onLeftOut,
  onClose,
}: {
  file: ParsedFile;
  planId: string;
  account: { id: string; name: string };
  mapping?: CsvMapping;
  onLeftOut: (done: Done) => void;
  onClose: () => void;
}) {
  const queryClient = useQueryClient();
  const undo = useUndo(planId);
  const [progress, setProgress] = useState<Progress>({ status: "idle" });
  const [totals, setTotals] = useState<Totals>({ inserted: 0, matched: 0, duplicates: 0, beforeStart: 0 });
  const [activityIds, setActivityIds] = useState<string[]>([]);
  const [leftOut, setLeftOut] = useState<LeftOut[]>([]);

  const list = file.transactions;
  const dates = list.map((t) => t.date).sort();
  const out = list.filter((t) => t.amount < 0).reduce((sum, t) => sum + t.amount, 0);
  const inn = list.filter((t) => t.amount > 0).reduce((sum, t) => sum + t.amount, 0);
  const parts = useMemo(() => fileParts(list, MAX_PUSH_TRANSACTIONS), [list]);

  async function send(from: number) {
    let sum = from === 0 ? { inserted: 0, matched: 0, duplicates: 0, beforeStart: 0 } : totals;
    const ids = from === 0 ? [] : [...activityIds];
    const left = from === 0 ? [] : [...leftOut];
    for (let part = from; part < parts.length; part++) {
      setProgress({ status: "sending", done: part });
      try {
        const result = await call(
          planApi.import.file.$post({
            param: { planId },
            json: { accountId: account.id, transactions: parts[part]!, ...(mapping ? { mapping } : {}) },
          }),
        );
        sum = {
          inserted: sum.inserted + result.inserted,
          matched: sum.matched + result.matched,
          duplicates: sum.duplicates + result.duplicates,
          beforeStart: sum.beforeStart + result.beforeStart,
        };
        if (result.activityId) ids.push(result.activityId);
        for (const { providerTxnId, ...same } of result.leftOut)
          left.push({ row: parts[part]!.find((t) => t.providerTxnId === providerTxnId)!, ...same });
        setLeftOut(left);
        setTotals(sum);
        setActivityIds(ids);
      } catch (error) {
        setProgress({ status: "failed", done: part, message: errorMessage(error) });
        void queryClient.invalidateQueries({ queryKey: planKeys.all(planId) });
        return;
      }
    }
    void queryClient.invalidateQueries({ queryKey: planKeys.all(planId) });
    if (ids.length > 0) rememberChange(planId, ids);
    // Something for the person to look at, so the dialog stays and says the rest itself.
    if (left.length > 0) return onLeftOut({ leftOut: left, summary: importSummary(account.name, sum) });
    showToast({
      message: importSummary(account.name, sum),
      ...(ids.length > 0 ? { undo: () => [...ids].reverse().forEach((id) => undo(id)) } : {}),
    });
    onClose();
  }

  return (
    <section aria-label="Preview" className="flex flex-col gap-3">
      {list.length === 0 ? (
        <p className="text-negative">No transactions can be read with these columns.</p>
      ) : (
        <>
          <p>
            <span className="font-semibold">{plural(list.length, "transaction", "transactions")}</span>,{" "}
            {showDate(dates[0]!)} to {showDate(dates.at(-1)!)}. Money out <Money amount={cents(out)} />, money in{" "}
            <Money amount={cents(inn)} />.
            {file.balance && (
              <span className="block text-small text-slate">
                The file says the balance was <Money amount={cents(file.balance.amount)} /> on{" "}
                {showDate(file.balance.date)}.
              </span>
            )}
          </p>
          <div className="overflow-x-auto rounded-control border border-rule">
            <table className="w-full text-small">
              <thead className="text-left text-slate">
                <tr>
                  <th className="px-3 py-1.5 font-normal">Date</th>
                  <th className="px-3 py-1.5 font-normal">Bank text</th>
                  <th className="px-3 py-1.5 text-right font-normal">Amount</th>
                </tr>
              </thead>
              <tbody>
                {list.slice(0, 5).map((t) => (
                  <tr key={t.providerTxnId} className="border-t border-rule">
                    <td className="px-3 py-1.5 whitespace-nowrap">{showDate(t.date)}</td>
                    <td className="max-w-[360px] truncate px-3 py-1.5">{t.description}</td>
                    <td className="px-3 py-1.5 text-right">
                      <Money amount={cents(t.amount)} tone="flow" />
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        </>
      )}
      {file.problems.length > 0 && (
        <details className="text-small">
          <summary className="cursor-default text-negative">
            {plural(file.problems.length, "row", "rows")} can't be read and will be left out
          </summary>
          <ul className="mt-1 list-disc pl-5 text-slate">
            {file.problems.slice(0, 10).map((p) => (
              <li key={p.row}>
                Row {p.row}: {p.message}
              </li>
            ))}
          </ul>
        </details>
      )}
      <p className="text-small text-slate">Transactions already in {account.name} are left out.</p>
      {progress.status === "failed" && (
        <p role="alert" className="text-negative">
          {progress.message}{" "}
          {progress.done > 0 && `The first ${parts.slice(0, progress.done).flat().length} transactions were imported.`}
        </p>
      )}
      <div className="flex flex-wrap justify-end gap-2">
        <Button onPress={onClose}>Cancel</Button>
        <Button
          variant="primary"
          isDisabled={list.length === 0 || progress.status === "sending"}
          onPress={() => void send(progress.status === "failed" ? progress.done : 0)}
        >
          {progress.status === "sending"
            ? parts.length > 1
              ? `Importing part ${progress.done + 1} of ${parts.length}…`
              : "Importing…"
            : progress.status === "failed"
              ? "Try again"
              : `Import ${plural(list.length, "transaction", "transactions")}`}
        </Button>
      </div>
    </section>
  );
}

// ── Left out ──────────────────────────────────────────────────────────────────

/**
 * After an import: the rows left out because the account has one like them from a few days apart. That's
 * usually the same transaction with another date, but it can be a second purchase, such as a daily fare,
 * so each can be imported anyway.
 */
function LeftOutStep({
  leftOut,
  summary,
  planId,
  account,
  onClose,
}: Done & { planId: string; account: { id: string; name: string }; onClose: () => void }) {
  const today = useToday();
  const add = useImportAnyway(planId, account.id);
  const [added, setAdded] = useState<ReadonlySet<string>>(new Set());
  return (
    <section aria-label="Left out" className="flex flex-col gap-3">
      <p role="status">{summary}.</p>
      <p>
        {leftOut.length === 1
          ? "This transaction was left out because it looks"
          : `These ${leftOut.length} transactions were left out because they look`}{" "}
        like {leftOut.length === 1 ? "one" : "ones"} already in {account.name} from another day. Import any that{" "}
        {leftOut.length === 1 ? "is" : "are"} a different purchase.
      </p>
      <ul className="max-h-[340px] overflow-y-auto rounded-control border border-rule">
        {leftOut.map(({ row, date, payee }) => (
          <li
            key={row.providerTxnId}
            className="flex items-center gap-3 border-b border-rule px-3 py-2 last:border-b-0"
          >
            <div className="min-w-0 flex-1">
              <div className="flex items-baseline gap-3">
                <span className="flex-none text-slate">{dayLabel(row.date, today)}</span>
                <span className="truncate font-semibold">{row.description}</span>
                <Money amount={cents(row.amount)} tone="flow" className="ml-auto" />
              </div>
              <p className="text-small text-slate">
                Already there: {payee ?? "no payee"} on {dayLabel(date, today)}
              </p>
            </div>
            <div className="flex w-[124px] flex-none justify-end">
              {added.has(row.providerTxnId) ? (
                <span className="text-small text-slate">Imported</span>
              ) : (
                <Button
                  saves
                  size="small"
                  aria-label={`Import ${row.description}, ${dayLabel(row.date, today)}, anyway`}
                  isDisabled={add.isPending}
                  onPress={() =>
                    add.mutate(row, { onSuccess: () => setAdded((ids) => new Set(ids).add(row.providerTxnId)) })
                  }
                >
                  Import anyway
                </Button>
              )}
            </div>
          </li>
        ))}
      </ul>
      {add.isError && (
        <p role="alert" className="text-negative">
          {add.error.message}
        </p>
      )}
      <div className="flex justify-end">
        <Button variant="primary" onPress={onClose}>
          Close
        </Button>
      </div>
    </section>
  );
}

function useImportAnyway(planId: string, accountId: string) {
  const queryClient = useQueryClient();
  return useMutation({
    mutationFn: (row: LeftOut["row"]) =>
      call(planApi.import.file.$post({ param: { planId }, json: { accountId, transactions: [row], anyway: true } })),
    onSuccess: (result) => {
      if (result.activityId) rememberChange(planId, [result.activityId]);
      void queryClient.invalidateQueries({ queryKey: planKeys.all(planId) });
    },
  });
}

function importSummary(accountName: string, t: Totals): string {
  const parts = [
    `${t.inserted} to approve`,
    t.matched > 0 ? `${t.matched} matched to ones you entered` : null,
    t.duplicates > 0 ? `${t.duplicates} already there` : null,
    t.beforeStart > 0 ? `${t.beforeStart} from before your YNAB history ends` : null,
  ].filter((p) => p !== null);
  return `Imported into ${accountName}: ${parts.join(", ")}`;
}

// ── A labelled choice ─────────────────────────────────────────────────────────

function Choice({
  label,
  options,
  value,
  onChange,
  note,
}: {
  label: string;
  options: { id: string; name: string }[];
  value: string;
  onChange: (value: string) => void;
  note?: string | undefined;
}) {
  return (
    <Select
      selectedKey={value}
      onSelectionChange={(key) => key !== null && onChange(String(key))}
      className="flex min-w-0 flex-col gap-1"
    >
      <Label className={labelClass}>{label}</Label>
      <AriaButton
        className={cx(inputClass, "flex items-center justify-between gap-2 text-left data-focus-visible:border-ink")}
      >
        <SelectValue className="truncate">{({ selectedText }) => selectedText}</SelectValue>
        <svg aria-hidden="true" viewBox="0 0 16 16" className="size-4 flex-none">
          <path
            d="M4 6l4 4 4-4"
            fill="none"
            stroke="currentColor"
            strokeWidth="2"
            strokeLinecap="round"
            strokeLinejoin="round"
          />
        </svg>
      </AriaButton>
      {note && <span className="text-small text-slate">{note}</span>}
      <Popover
        offset={4}
        className="w-(--trigger-width) min-w-[220px] rounded-control bg-chalk p-1 text-ink shadow-pop outline-none"
      >
        <ListBox items={options} className="max-h-[300px] overflow-y-auto outline-none">
          {(o) => (
            <ListBoxItem
              id={o.id}
              textValue={o.name}
              className="flex min-h-10 cursor-default items-center rounded-tab px-2.5 outline-none data-focused:bg-nav data-hovered:bg-nav data-selected:font-semibold"
            >
              {o.name}
            </ListBoxItem>
          )}
        </ListBox>
      </Popover>
    </Select>
  );
}
