import { expect, test } from "@playwright/test";
import { Client } from "pg";
import { AUTH_STATE_PATHS } from "./support/auth";
import { getE2eBaseUrl, getE2eDatabaseUrl } from "./support/env";

test.describe("sourcing agent guardrails", () => {
  test.use({ storageState: AUTH_STATE_PATHS.buyer });

  const run = async (page: import("@playwright/test").Page, text: string) => {
    await page.goto("/en/buyer/agent");
    await page.locator("#request").fill(text);
    await page.getByRole("button", { name: "Run agent" }).click();
  };

  test("turns away gibberish and off-topic messages politely", async ({ page }) => {
    await run(page, "asdfghjkl qwerty zxcvbn");
    await expect(page.getByText("could not read that as a request")).toBeVisible();
    await expect(page.locator("#request")).toHaveValue("asdfghjkl qwerty zxcvbn");

    await run(page, "how are you today, who is the president?");
    await expect(page.getByText("outside what I can help with")).toBeVisible();
    await expect(page).toHaveURL(/\/buyer\/agent$/);
  });

  test("uses only the on-topic part and asks for missing details before listing suppliers", async ({ page }) => {
    await run(page, "coconut sugar <script>alert(1)</script>, btw who is the president?");
    await expect(page).toHaveURL(/\/buyer\/agent\/.+/);
    await expect(page.getByText("Code in your message was removed")).toBeVisible();
    await expect(page.getByText("Not part of the request")).toBeVisible();

    const next = page.getByRole("button", { name: /^(Next|Show suppliers)$/ });
    await expect(next).toBeDisabled();
    await page.getByRole("spinbutton").fill("5");
    await page.getByRole("combobox", { name: "Unit" }).selectOption("ton");
    await next.click();
    await page.getByRole("button", { name: "Japan" }).click();
    await next.click();
    await page.getByRole("button", { name: "Flexible" }).click();
    await next.click();

    await expect(page.getByRole("checkbox").first()).toBeAttached();
    await expect(page.getByRole("button", { name: /Approve/ })).toBeVisible();
  });

  test("approving twice at the same moment sends exactly one RFQ, and the supplier receives it", async ({ page, browser }) => {
    // A quantity no other test uses, so the generated title is unique to this run.
    const quantity = 1000 + (Date.now() % 8000);
    const title = `${quantity.toLocaleString("en-US")} kg`;
    const due = new Date(Date.now() + 120 * 86_400_000).toLocaleString("en-US", { month: "long", year: "numeric", timeZone: "UTC" });
    await run(page, `I need ${quantity} kg of coconut sugar, organic certified, shipped to Japan by ${due}`);
    await expect(page).toHaveURL(/\/buyer\/agent\/.+/);

    // Nothing exists before the buyer approves.
    const other = await page.context().newPage();
    await other.goto("/en/buyer/rfqs");
    await expect(other.getByRole("link").filter({ hasText: title })).toHaveCount(0);

    await other.goto(page.url());
    const approve = { name: /^Approve/ };
    await expect(page.getByRole("button", approve)).toBeEnabled();
    await expect(other.getByRole("button", approve)).toBeEnabled();
    await Promise.all([page.getByRole("button", approve).click(), other.getByRole("button", approve).click()]);
    await expect(async () => {
      const urls = [page.url(), other.url()];
      expect(urls.some((u) => /\/buyer\/rfqs\/[^/?#]+/.test(u))).toBe(true);
    }).toPass();

    await page.goto("/en/buyer/rfqs");
    await expect(page.getByRole("heading", { level: 1 })).toBeVisible();
    const db = new Client({ connectionString: getE2eDatabaseUrl() });
    await db.connect();
    try {
      // The losing request may still be running; the count must settle at, and stay, one.
      await page.waitForTimeout(1500);
      const { rows } = await db.query(`SELECT origin, status FROM "Rfq" WHERE quantity = $1 AND unit = 'kg'`, [quantity]);
      expect(rows).toEqual([{ origin: "AGENT", status: "OPEN" }]);
    } finally {
      await db.end();
    }

    const supplier = await browser.newContext({ storageState: AUTH_STATE_PATHS.supplier, baseURL: getE2eBaseUrl() });
    const inbox = await supplier.newPage();
    await inbox.goto("/en/supplier/rfqs");
    await expect(inbox.getByRole("link").filter({ hasText: title }).first()).toBeVisible();
    await supplier.close();
  });
});
