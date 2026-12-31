/** Importing a bank file can be left at any step. */
import { expect, test, vi } from "vitest";
import { page, userEvent } from "vitest/browser";
import { account, button, showScreen } from "../test/screen";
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
