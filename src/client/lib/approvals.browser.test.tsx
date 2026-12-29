/** Approving with the list on the screen: when the rest of the list is read again, and when it's left as it is. */
import { QueryClient, QueryClientProvider, useInfiniteQuery } from "@tanstack/react-query";
import { beforeEach, expect, test, vi } from "vitest";
import { render } from "vitest-browser-react";
import {
  type ApprovalItem,
  approvalKeys,
  type ApprovalsData,
  approvalsQuery,
  approvalsView,
  useApprovalWrites,
} from "./approvals";

const ALL = approvalKeys.approvals("p1", undefined);
const server = {
  waiting: [] as ApprovalItem[],
  reads: 0,
  fails: false,
  /** Holds back the answer to an approval, or to a read. */
  approving: null as Promise<void> | null,
  reading: null as Promise<void> | null,
};
const json = (body: unknown, status = 200) =>
  new Response(JSON.stringify(body), { status, headers: { "Content-Type": "application/json" } });

const shop = (id: string, payee: string, suggestedCategoryId: string | null) =>
  ({
    id,
    payee,
    accountId: "a1",
    needsCategory: true,
    transferTransactionId: null,
    lines: [{ id: `line ${id}`, categoryId: null, amount: -100, shared: null }],
    suggestedCategoryId,
    suggestedShared: false,
    suggestedSame: null,
    suggestedTransfer: null,
  }) as unknown as ApprovalItem;

beforeEach(() => {
  Object.assign(server, { reads: 0, fails: false, approving: null, reading: null });
  server.waiting = [
    shop("1", "Costco", "groceries"),
    shop("2", "Costco", "groceries"),
    shop("3", "Netflix", "fun"),
    shop("4", "Shell", "fuel"),
  ];
  vi.stubGlobal("fetch", async (input: RequestInfo | URL, init?: RequestInit) => {
    const url = input instanceof Request ? input.url : String(input);
    if (!url.includes("/approvals")) return json({});
    if (init?.method !== "POST") {
      server.reads++;
      const answer = { total: server.waiting.length, transactions: server.waiting, nextCursor: null, vanished: [] };
      await server.reading;
      return json(answer);
    }
    await server.approving;
    if (server.fails) return json({ error: { code: "invalid", message: "No." } }, 422);
    const { items } = JSON.parse(init.body as string) as { items: { transactionId: string }[] };
    server.waiting = server.waiting.filter((t) => !items.some((i) => i.transactionId === t.id));
    return json({
      activityId: "x",
      summary: "Approved",
      action: "transaction.approve",
      undoable: true,
      register: null,
    });
  });
});

function List() {
  const { data } = useInfiniteQuery(approvalsQuery("p1", undefined));
  const { approve } = useApprovalWrites("p1");
  return data?.transactions.map((t) => (
    <div key={t.id}>
      <button type="button" onClick={() => approve({ transactionId: t.id, categoryId: t.suggestedCategoryId })}>
        Approve {t.id}
      </button>
      <button type="button" onClick={() => approve({ transactionId: t.id, categoryId: "other" })}>
        Other {t.id}
      </button>
    </div>
  ));
}

async function open() {
  const client = new QueryClient({ defaultOptions: { queries: { staleTime: 60_000, retry: false } } });
  const screen = await render(
    <QueryClientProvider client={client}>
      <List />
    </QueryClientProvider>,
  );
  const click = (name: string) => screen.getByRole("button", { name, exact: true }).click();
  await expect.element(screen.getByRole("button", { name: "Approve 1" })).toBeVisible();
  expect(server.reads).toBe(1);
  const settled = () => vi.waitFor(() => expect(client.isMutating() + client.isFetching()).toBe(0));
  const shown = () => approvalsView(client.getQueryData<ApprovalsData>(ALL)!).transactions.map((t) => t.id);
  return { client, click, settled, shown };
}

test("several approved in a row don't read the list again, until it's next opened", async () => {
  const { client, click, settled, shown } = await open();
  for (const id of ["1", "3", "4"]) {
    await click(`Approve ${id}`);
    await settled();
  }
  expect(shown()).toEqual(["2"]);
  expect(server.reads).toBe(1);
  expect(client.getQueryState(ALL)?.isInvalidated).toBe(true);
});

test("several approved before the first is answered don't read it either", async () => {
  const { click, settled, shown } = await open();
  let answer = () => {};
  server.approving = new Promise((resolve) => (answer = resolve));
  await click("Approve 3");
  await click("Approve 4");
  answer();
  await settled();
  expect(shown()).toEqual(["1", "2"]);
  expect(server.reads).toBe(1);
});

test("one that may change the list has it read again after the last of several", async () => {
  const { click, settled, shown } = await open();
  let answer = () => {};
  server.approving = new Promise((resolve) => (answer = resolve));
  await click("Other 1");
  await click("Approve 3");
  answer();
  await settled();
  expect(shown()).toEqual(["2", "4"]);
  expect(server.reads).toBe(2);
});

test("a category that may change what's suggested for the payee's others reads it again", async () => {
  const { click, settled } = await open();
  await click("Other 1");
  await settled();
  expect(server.reads).toBe(2);
});

test("a read that an approval cut off is made after it", async () => {
  const { client, click, settled, shown } = await open();
  let answer = () => {};
  server.reading = new Promise((resolve) => (answer = resolve));
  // As after another change, such as a payee's new name.
  void client.invalidateQueries({ queryKey: ALL });
  await vi.waitFor(() => expect(server.reads).toBe(2));
  await click("Approve 3");
  server.reading = null;
  answer();
  await vi.waitFor(() => expect(server.reads).toBe(3));
  await settled();
  expect(shown()).toEqual(["1", "2", "4"]);
});

test("a read answered from before the approval is made again", async () => {
  const { client, click, settled, shown } = await open();
  let answer = () => {};
  server.approving = new Promise((resolve) => (answer = resolve));
  await click("Approve 3");
  await vi.waitFor(() => expect(shown()).toEqual(["1", "2", "4"]));
  await client.refetchQueries({ queryKey: ALL });
  expect(shown()).toContain("3");
  answer();
  await settled();
  expect(shown()).toEqual(["1", "2", "4"]);
  expect(server.reads).toBe(3);
});

test("one that's refused comes back, and the list is read again", async () => {
  const { click, settled, shown } = await open();
  server.fails = true;
  await click("Approve 3");
  await settled();
  expect(shown()).toEqual(["1", "2", "3", "4"]);
  expect(server.reads).toBe(2);
});
