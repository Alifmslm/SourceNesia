import { expect, test, type Page } from "@playwright/test";
import { getE2eBaseUrl } from "./support/env";
import {
  buyerRegistration,
  supplierRegistration,
  type BuyerRegistrationData,
  type SupplierRegistrationData,
} from "./support/data";

const SESSION_COOKIE = "sourcenesia_session";

async function fillRegistration(
  page: Page,
  data: BuyerRegistrationData | SupplierRegistrationData,
) {
  await page.getByLabel("Full name", { exact: true }).fill(data.fullName);
  await page.getByLabel("Company name", { exact: true }).fill(data.companyName);
  await page.getByLabel("Work email", { exact: true }).fill(data.email);
  await page.getByLabel("Password", { exact: true }).fill(data.password);

  if (data.role === "BUYER") {
    await page.getByLabel("Country", { exact: true }).selectOption(data.country);
  } else {
    await page.getByLabel("Province", { exact: true }).selectOption(data.province);
  }
  await page.getByLabel("Business type", { exact: true }).selectOption(data.businessType);
}

test.describe("registration", () => {
  test("role card content is vertically stacked and centered", async ({ page }) => {
    await page.goto("/en/register");

    for (const name of [/I'm a buyer/i, /I'm an Indonesian supplier/i]) {
      const card = page.getByRole("radio", { name }).locator("..");
      const icon = card.locator(":scope > span").first();
      const text = card.locator(":scope > span").nth(1);
      const cardBox = await card.boundingBox();
      const iconBox = await icon.boundingBox();
      const textBox = await text.boundingBox();
      if (!cardBox || !iconBox || !textBox) throw new Error("Role card content should be visible");

      expect(textBox.y).toBeGreaterThanOrEqual(iconBox.y + iconBox.height);
      const iconCenter = iconBox.x + iconBox.width / 2;
      const textCenter = textBox.x + textBox.width / 2;
      expect(Math.abs(iconCenter - textCenter)).toBeLessThanOrEqual(1);
      const topSpace = iconBox.y - cardBox.y;
      const bottomSpace = cardBox.y + cardBox.height - textBox.y - textBox.height;
      expect(Math.abs(topSpace - bottomSpace)).toBeLessThanOrEqual(1);
    }
  });

  test("buyer registration creates an account and reaches the buyer dashboard", async ({
    page,
    context,
  }) => {
    const buyer = buyerRegistration();

    await page.goto("/en/register");
    await expect(page.getByRole("radio", { name: /I'm a buyer/i })).toBeChecked();
    await fillRegistration(page, buyer);
    await page.getByRole("button", { name: "Create account", exact: true }).click();

    await expect(page).toHaveURL(/\/en\/buyer\/dashboard$/);
    await expect(page.getByRole("heading", { level: 1 })).toContainText("Welcome back");
    await expect(page.getByRole("main")).toContainText(buyer.companyName);
    expect((await context.cookies()).some((cookie) => cookie.name === SESSION_COOKIE)).toBe(true);

    // Auto-signed-in users are sent from auth pages back to their dashboard.
    await page.goto("/en/login");
    await expect(page).toHaveURL(/\/en\/buyer\/dashboard$/);
  });

  test("supplier registration creates an account and reaches the supplier dashboard", async ({
    page,
    context,
  }) => {
    const supplier = supplierRegistration();

    await page.goto("/en/register?role=supplier");
    await expect(page.getByRole("radio", { name: /I'm an Indonesian supplier/i })).toBeChecked();
    await expect(page.getByLabel("Province", { exact: true })).toBeVisible();
    await fillRegistration(page, supplier);
    await page.getByRole("button", { name: "Create account", exact: true }).click();

    await expect(page).toHaveURL(/\/en\/supplier\/dashboard$/);
    await expect(page.getByRole("heading", { level: 1 })).toContainText("Welcome back");
    await expect(page.getByRole("main")).toContainText(supplier.companyName);
    expect((await context.cookies()).some((cookie) => cookie.name === SESSION_COOKIE)).toBe(true);

    await page.goto("/en/register");
    await expect(page).toHaveURL(/\/en\/supplier\/dashboard$/);
  });

  test("empty registration shows field validation errors and creates no session", async ({
    page,
    context,
  }) => {
    await page.goto("/en/register");
    await page.getByRole("button", { name: "Create account", exact: true }).click();

    await expect(page.getByText("Please fix the highlighted fields.")).toBeVisible();
    await expect(page.getByLabel("Full name", { exact: true })).toHaveAttribute("aria-invalid", "true");
    await expect(page.getByLabel("Company name", { exact: true })).toHaveAttribute("aria-invalid", "true");
    await expect(page.getByLabel("Work email", { exact: true })).toHaveAttribute("aria-invalid", "true");
    await expect(page.getByLabel("Password", { exact: true })).toHaveAttribute("aria-invalid", "true");
    await expect(page.getByText("This field is required.").first()).toBeVisible();
    await expect(page.getByText("Use at least 8 characters.")).toBeVisible();
    await expect(page.getByText("Choose an option from the list.")).toHaveCount(2);
    await expect(page).toHaveURL(/\/en\/register$/);
    expect((await context.cookies()).some((cookie) => cookie.name === SESSION_COOKIE)).toBe(false);
  });

  test("invalid email and password requirement errors are specific", async ({ page, context }) => {
    const data = buyerRegistration({ email: "not-an-email" });

    await page.goto("/en/register");
    await fillRegistration(page, data);
    await page.getByLabel("Password", { exact: true }).fill("passwordonly");
    await page.getByRole("button", { name: "Create account", exact: true }).click();

    await expect(page.getByText("Enter a valid email address.")).toBeVisible();
    await expect(page.getByText("Add at least one number to your password.")).toBeVisible();
    await expect(page.getByLabel("Work email", { exact: true })).toHaveValue("");
    await expect(page.getByLabel("Password", { exact: true })).toHaveValue("");

    await page.getByLabel("Password", { exact: true }).fill("12345678");
    await page.getByRole("button", { name: "Create account", exact: true }).click();

    await expect(page.getByText("Add at least one letter to your password.")).toBeVisible();
    await expect(page.getByText("Add at least one number to your password.")).not.toBeVisible();
    await expect(page).toHaveURL(/\/en\/register$/);
    expect((await context.cookies()).some((cookie) => cookie.name === SESSION_COOKIE)).toBe(false);
  });

  test("validation errors preserve all non-password registration values", async ({ page }) => {
    const data = buyerRegistration({ password: "passwordonly" });

    await page.goto("/en/register");
    await fillRegistration(page, data);
    await page.getByRole("button", { name: "Create account", exact: true }).click();

    await expect(page.getByText("Add at least one number to your password.")).toBeVisible();
    await expect(page.getByLabel("Password", { exact: true })).toHaveValue("");
    await expect(page.getByRole("radio", { name: /I'm a buyer/i })).toBeChecked();
    await expect(page.getByLabel("Full name", { exact: true })).toHaveValue(data.fullName);
    await expect(page.getByLabel("Company name", { exact: true })).toHaveValue(data.companyName);
    await expect(page.getByLabel("Work email", { exact: true })).toHaveValue(data.email);
    await expect(page.getByLabel("Country", { exact: true })).toHaveValue(data.country);
    await expect(page.getByLabel("Business type", { exact: true })).toHaveValue(data.businessType);
  });

  test("duplicate email registration is rejected", async ({ page, browser }) => {
    const first = buyerRegistration();

    await page.goto("/en/register");
    await fillRegistration(page, first);
    await page.getByRole("button", { name: "Create account", exact: true }).click();
    await expect(page).toHaveURL(/\/en\/buyer\/dashboard$/);

    const duplicate = buyerRegistration({ email: first.email });
    const secondContext = await browser.newContext({ baseURL: getE2eBaseUrl() });
    try {
      const secondPage = await secondContext.newPage();
      await secondPage.goto("/en/register");
      await fillRegistration(secondPage, duplicate);
      await secondPage.getByRole("button", { name: "Create account", exact: true }).click();

      await expect(
        secondPage.getByText("An account with this email already exists. Try signing in."),
      ).toBeVisible();
      await expect(secondPage.getByLabel("Password", { exact: true })).toHaveValue(duplicate.password);
      await expect(secondPage).toHaveURL(/\/en\/register$/);
      expect((await secondContext.cookies()).some((cookie) => cookie.name === SESSION_COOKIE)).toBe(
        false,
      );
    } finally {
      await secondContext.close();
    }
  });
});
