import { expect, test } from "@playwright/test";

test.describe("public smoke", () => {
  test("landing page renders hero, navigation, and supplier search @smoke @mobile", async ({
    page,
  }) => {
    const response = await page.goto("/en");
    expect(response?.ok()).toBe(true);

    await expect(page).toHaveTitle(/SourceNesia/);
    await expect(page.getByRole("banner").getByRole("link", { name: "SourceNesia home" })).toBeVisible();
    await expect(page.getByRole("heading", { level: 1 })).toContainText("Find Indonesian suppliers");
    // Shipment tracking does not exist, so the site must not promise it.
    await expect(page.locator("html")).not.toContainText(/track (every|your) shipment/i);
    expect(response?.headers()["content-security-policy"]).toContain("frame-ancestors 'self'");
    const searchbox = page.getByRole("searchbox", { name: "What do you want to source?" });
    await expect(searchbox).toBeVisible();
    const placeholderFits = await searchbox.evaluate((element) => {
      const input = element as HTMLInputElement;
      const style = window.getComputedStyle(input);
      const context = document.createElement("canvas").getContext("2d");
      if (!context) return false;
      context.font = `${style.fontSize} ${style.fontFamily}`;
      const padding = parseFloat(style.paddingLeft) + parseFloat(style.paddingRight);
      return context.measureText(input.placeholder).width <= input.clientWidth - padding;
    });
    expect(placeholderFits).toBe(true);
    await expect(page.getByRole("button", { name: "Find suppliers" })).toBeVisible();
  });

  test("public supplier profile loads without auth @smoke @mobile", async ({ page }) => {
    const response = await page.goto("/en/suppliers/kelapa-sari-organik");
    expect(response?.ok()).toBe(true);
    await expect(page.getByRole("heading", { level: 1, name: "Kelapa Sari Organik" })).toBeVisible();
    await expect(page.getByRole("main")).toBeVisible();
  });
});
