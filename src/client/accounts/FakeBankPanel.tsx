import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { dayLabel } from "../../domain/dates";
import { plural } from "../../domain/words";
import { fakeBankQuery, moveFakeClock, setFakeSwitch } from "../lib/connections";
import { planKeys } from "../lib/plan";
import { useToday } from "../lib/thisMonth";
import { showToast } from "../lib/toast";
import { Button } from "../ui/Button";

type SwitchName = "login_broken" | "down" | "new_accounts" | "revoked";

/** Each switch's two labels: to turn it on, and to turn it off. */
const SWITCHES: { name: SwitchName; on: string; off: string }[] = [
  { name: "login_broken", on: "Break the login", off: "Fix the login" },
  { name: "down", on: "Take the bank down", off: "Bring the bank back" },
  { name: "new_accounts", on: "Add a bank account", off: "Remove the added account" },
  { name: "revoked", on: "Withdraw access", off: "Restore access" },
];

/**
 * Development only (technical design §9.5): the Fake bank's clock, which syncs every Fake link when it
 * moves, and switches for the awkward cases a real bank brings.
 */
export function FakeBankPanel({ planId }: { planId: string }) {
  const queryClient = useQueryClient();
  const today = useToday();
  const fake = useQuery(fakeBankQuery);
  const refresh = () =>
    Promise.all([
      queryClient.invalidateQueries({ queryKey: fakeBankQuery.queryKey }),
      queryClient.invalidateQueries({ queryKey: planKeys.all(planId) }),
    ]);

  const clock = useMutation({
    mutationFn: moveFakeClock,
    onSuccess: (result) => {
      const added = result.synced.reduce((sum, s) => sum + s.totals.inserted, 0);
      const failed = result.synced.filter((s) => s.error).length;
      showToast({
        message: `The Fake bank is at ${dayLabel(result.today, today)}. ${added === 1 ? "1 new transaction" : `${added} new transactions`}${failed > 0 ? `, ${plural(failed, "link", "links")} didn't sync` : ""}.`,
        tone: failed > 0 ? "error" : "info",
      });
    },
    onError: (error) => showToast({ message: error.message, tone: "error" }),
    onSettled: refresh,
  });
  const toggle = useMutation({
    mutationFn: ({ connectionId, name, on }: { connectionId: string; name: SwitchName; on: boolean }) =>
      setFakeSwitch(connectionId, name, on),
    onError: (error) => showToast({ message: error.message, tone: "error" }),
    onSettled: refresh,
  });

  if (!fake.data) return null;
  const links = fake.data.links.filter((l) => l.planId === planId);
  const busy = clock.isPending || toggle.isPending;
  return (
    <section
      aria-label="Fake bank"
      className="mt-4 flex flex-col gap-2 rounded-control border-2 border-dashed border-rule p-3"
    >
      <h2 className="text-small font-semibold text-slate">Fake bank (development only)</h2>
      <p className="text-small">
        Its clock is at <span className="font-semibold">{dayLabel(fake.data.today, today)}</span>
        {fake.data.today !== today && ". Moving it syncs every Fake link."}
      </p>
      <div className="flex flex-wrap gap-1.5">
        <Button size="small" isDisabled={busy} onPress={() => clock.mutate({ days: 1 })}>
          Move on a day
        </Button>
        <Button size="small" isDisabled={busy} onPress={() => clock.mutate({ days: 7 })}>
          Move on a week
        </Button>
        {fake.data.today !== today && (
          <Button size="small" variant="quiet" isDisabled={busy} onPress={() => clock.mutate({ date: null })}>
            Set it back to today
          </Button>
        )}
      </div>
      {links.map((link) => (
        <div key={link.connectionId} className="flex flex-col gap-1.5 border-t border-rule pt-2">
          <span className="text-small font-semibold">{link.institutionName}</span>
          <div className="flex flex-wrap gap-1.5">
            {SWITCHES.map((s) => {
              const on = link.switches.includes(s.name);
              return (
                <Button
                  key={s.name}
                  size="small"
                  variant="quiet"
                  isDisabled={busy}
                  onPress={() => toggle.mutate({ connectionId: link.connectionId, name: s.name, on: !on })}
                >
                  {on ? s.off : s.on}
                </Button>
              );
            })}
          </div>
        </div>
      ))}
    </section>
  );
}
