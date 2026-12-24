/**
 * The pages of Settings, in two groups: what changes only this plan, and what every plan shares. Each says
 * what it's set to, or what still has to be chosen in it. Beside the open page on a wide screen, as plain
 * text so it isn't a second sidebar; a screen of its own on a phone. Bank links, payee rules and the YNAB
 * import are the plan's too, and open beside it from addresses of their own.
 */
import { useQuery } from "@tanstack/react-query";
import { Link, linkOptions, type LinkProps } from "@tanstack/react-router";
import type { ReactNode } from "react";
import { FULL_BPS, usualShareOf } from "../../domain/settlement";
import { plural } from "../../domain/words";
import { useWide } from "../accounts/rows";
import { type BackupStatus, backupsQuery } from "../lib/backups";
import { connectionsQuery, linkNote } from "../lib/connections";
import { categoriesQuery } from "../lib/register";
import { meQuery } from "../lib/queries";
import { rulesQuery } from "../lib/rules";
import { type Sharing, sharingQuery } from "../lib/sharing";
import { cx } from "../ui/cx";
import { Panel } from "../ui/Panel";
import { savedMappings, settleTarget } from "./categoryMappings";
import { SECTION_TITLES, type SectionId, type SettingsItem } from "./sections";

/** A few words at the end of an item: what it's set to, or, as a `todo`, what needs the person. */
interface Note {
  text: string;
  todo?: boolean;
}

function useNotes(planId: string, wide: boolean) {
  const me = useQuery(meQuery).data;
  const sharing = useQuery(sharingQuery).data;
  const categories = useQuery(categoriesQuery(planId)).data;
  const links = useQuery(connectionsQuery(planId)).data?.connections;
  const rules = useQuery({ ...rulesQuery(planId), enabled: wide }).data?.rules;
  const backups = useQuery(backupsQuery).data;
  const plan = me?.plans.find((p) => p.id === planId);
  const notes: Partial<Record<SettingsItem, Note>> = {};
  if (plan) notes.plan = { text: plan.currency };
  if (me) notes.household = { text: plural(me.plans.length, "plan", "plans") };
  if (sharing && categories)
    notes["shared-expenses"] = sharingNote(
      planId,
      sharing,
      categories.groups.flatMap((g) => g.categories),
    );
  const problems = links?.filter((l) => linkNote(l)?.problem).length ?? 0;
  if (problems > 0) notes.connections = { text: `${plural(problems, "needs", "need")} you`, todo: true };
  else if (links) notes.connections = { text: links.length === 0 ? "None" : plural(links.length, "link", "links") };
  if (rules) notes.rules = { text: plural(rules.length, "rule", "rules") };
  if (plan && plan.ynabUpdatedAt !== null) notes.import = { text: "Following" };
  if (backups?.setUp) notes.backups = backupNote(backups);
  return { planName: plan?.name ?? "This plan", notes };
}

function backupNote({ running, problem, last }: BackupStatus): Note {
  if (running) return { text: "Backing up" };
  if (problem) return { text: problem === "failed" ? "Didn't finish" : "Overdue", todo: true };
  return { text: last ? "Weekly" : "None yet" };
}

/** The usual split, or what settling up still needs. */
function sharingNote(planId: string, sharing: Sharing, own: { id: string; name: string }[]): Note {
  const pair = sharing.pairs.find((p) => p.planAId === planId || p.planBId === planId);
  if (!pair) return { text: "Off" };
  if (!sharing.settlementAccounts[planId]) return { text: "Needs an account", todo: true };
  const shared = sharing.sharedCategories.filter((c) => !c.archived);
  if (shared.length === 0) return { text: "Needs categories", todo: true };
  const saved = savedMappings(sharing.mappings, planId, own);
  const missing = shared.filter((c) => !settleTarget(saved, c.id, own)).length;
  if (missing > 0) return { text: `${missing} to finish`, todo: true };
  const share = usualShareOf(pair, planId);
  return { text: `${share / 100} / ${(FULL_BPS - share) / 100}` };
}

export function SettingsNav({ planId, open }: { planId: string; open: SettingsItem | null }) {
  const wide = useWide();
  const { planName, notes } = useNotes(planId, wide);
  const item = (id: SectionId) => (
    <Item
      link={linkOptions({ to: "/plans/$planId/settings/$section", params: { planId, section: id } })}
      title={SECTION_TITLES[id]}
      on={open === id}
      note={notes[id]}
    />
  );
  return (
    <nav aria-label="Settings" className="flex flex-col gap-3 lg:gap-5">
      <Group title={planName} note="Only this plan">
        {item("plan")}
        {item("shared-expenses")}
        <Item
          link={linkOptions({ to: "/plans/$planId/connections", params: { planId } })}
          title="Bank links"
          on={open === "connections"}
          note={notes.connections}
        />
        {/* Left to a wider screen (product plan §9). */}
        {wide && (
          <>
            <Item
              link={linkOptions({ to: "/plans/$planId/rules", params: { planId } })}
              title="Payee rules"
              on={open === "rules"}
              note={notes.rules}
            />
            <Item
              link={linkOptions({ to: "/plans/$planId/import", params: { planId } })}
              title="Import from YNAB"
              on={open === "import"}
              note={notes.import}
            />
          </>
        )}
      </Group>
      <Group title="Every plan">
        {item("household")}
        {notes.backups && item("backups")}
        {item("device")}
      </Group>
    </nav>
  );
}

/** A group laid out like the accounts' groups on a phone: its name and who it's for, then a line for each item. Beside a page there's no panel and no lines. */
function Group({ title, note, children }: { title: string; note?: string; children: ReactNode }) {
  return (
    <Panel aria-label={title} className="pt-1.5 pb-1.5 lg:bg-transparent lg:px-2.5 lg:py-0">
      <div className="flex min-h-11 items-center justify-between gap-3 sm:min-h-8">
        <h2 className="min-w-0 truncate font-display text-subtitle font-bold">{title}</h2>
        {note && <span className="flex-none text-small text-slate">{note}</span>}
      </div>
      <ul className="lg:flex lg:flex-col lg:gap-px">{children}</ul>
    </Panel>
  );
}

function Item({
  link,
  title,
  on = false,
  note,
}: {
  link: LinkProps;
  title: string;
  on?: boolean;
  note?: Note | undefined;
}) {
  return (
    <li className="border-t border-rule lg:border-t-0">
      <Link
        {...link}
        aria-current={on ? "page" : undefined}
        className="-mx-2.5 flex min-h-11 items-center gap-2 rounded-tab px-2.5 py-1 text-[0.875rem] sm:text-body outline-none hover:bg-raised focus-visible:outline-2 focus-visible:outline-focus aria-[current=page]:bg-nav aria-[current=page]:font-semibold sm:min-h-9 lg:min-h-8"
      >
        <span className="min-w-0 leading-snug break-words">{title}</span>
        {note && (
          <span
            className={cx(
              "ml-auto flex-none text-small",
              note.todo ? "font-semibold text-negative" : "font-normal text-slate",
            )}
          >
            {note.text}
          </span>
        )}
        <svg
          aria-hidden="true"
          viewBox="0 0 16 16"
          className={cx("size-4 flex-none text-slate lg:hidden", !note && "ml-auto")}
        >
          <path
            d="M6 3l5 5-5 5"
            fill="none"
            stroke="currentColor"
            strokeWidth="2"
            strokeLinecap="round"
            strokeLinejoin="round"
          />
        </svg>
      </Link>
    </li>
  );
}
