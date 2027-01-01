/** Importing a bank file can be left at any step. */
import { expect, test, vi } from "vitest";
import { page, userEvent } from "vitest/browser";
import { account, button, press, showScreen } from "../test/screen";
import { FileImportDialog } from "./FileImportDialog";

test("a file that can't be read leaves Close in the dialog", async () => {
  // On a phone, the sheet has an X named Close as well.
  await page.viewport(1280, 900);
  const onClose = vi.fn();
  await showScreen(
    () => <FileImportDialog planId="p1" account={account("a1", "Chequing")} isOpen onClose={onClose} />,
    {
      at: "/accounts",
      answers: {
        "GET /api/me": () => new Response(null, { status: 404 }),
        "GET /api/plans/p1/import/file/a1": () => ({ mapping: null }),
      },
    },
  );
  await expect.element(button("Choose a file")).toBeVisible();

  const input = document.querySelector<HTMLInputElement>("input[type=file]")!;
  await userEvent.upload(input, new File(["not a bank file"], "picture.png", { type: "image/png" }));
  await expect.element(page.getByRole("dialog").getByText("picture.png")).toBeVisible();

  await button("Close").click();
  expect(onClose).toHaveBeenCalledOnce();
});

test("a CSV says when the account's columns can't load, and Try again brings them", async () => {
  await page.viewport(1280, 900);
  const onClose = vi.fn();
  let fails = true;
  const { client } = await showScreen(
    () => <FileImportDialog planId="p1" account={account("a1", "Chequing")} isOpen onClose={onClose} />,
    {
      at: "/accounts",
      answers: {
        "GET /api/me": () => new Response(null, { status: 404 }),
        "GET /api/plans/p1/import/file/a1": () =>
          fails
            ? Response.json({ error: { code: "internal", message: "The columns didn't load." } }, { status: 500 })
            : { mapping: null },
      },
    },
  );
  await expect.element(button("Choose a file")).toBeVisible();
  const input = document.querySelector<HTMLInputElement>("input[type=file]")!;
  await userEvent.upload(input, new File(["Date,Description,Amount\n2026-12-20,Bakery,-12.50\n"], "bank.csv"));

  await expect.element(page.getByRole("alert")).toHaveTextContent("The columns didn't load.");
  await button("Close").click();
  expect(onClose).toHaveBeenCalledOnce();

  fails = false;
  await press(button("Try again"));
  await expect.element(button("Import 1 transaction")).toBeVisible();
  await expect.element(page.getByRole("alert")).not.toBeInTheDocument();

  // Reading them again later and failing doesn't take away the columns being set.
  fails = true;
  await client.refetchQueries({ queryKey: ["plan", "p1", "file-mapping", "a1"] });
  await expect.element(button("Import 1 transaction")).toBeVisible();
});
