import { expect, test } from "@playwright/test";
import { loginAs } from "./support/auth";

const WIDTHS = [360, 1024, 1163, 1280, 1440];

/** Fields and category names that stick out of the card or button around them. */
function findOutside() {
  const out: string[] = [];
  for (const el of document.querySelectorAll("main form input:not([type=hidden]), main form select, main form textarea")) {
    const card = el.closest(".rounded-2xl");
    if (!card || el.classList.contains("sr-only")) continue;
    if (el.getBoundingClientRect().right > card.getBoundingClientRect().right + 1) out.push(el.id);
  }
  for (const radio of document.querySelectorAll("main form input[name=category]")) {
    const box = radio.nextElementSibling!;
    const text = document.createRange();
    text.selectNodeContents(box);
    if (text.getBoundingClientRect().right > box.getBoundingClientRect().right + 1) out.push(box.textContent ?? "category");
  }
  if (document.documentElement.scrollWidth > window.innerWidth) out.push("page scrolls sideways");
  return out;
}

for (const [role, path] of [
  ["supplier", "supplier/products/new"],
  ["buyer", "buyer/rfqs/new"],
] as const) {
  test(`${path} keeps every field inside its card at any width`, async ({ page }) => {
    await loginAs(page, role);
    for (const locale of ["en", "id"]) {
      await page.goto(`/${locale}/${path}`);
      await expect(page.locator("input[name=category]").first()).toBeAttached();
      for (const width of WIDTHS) {
        await page.setViewportSize({ width, height: 900 });
        expect(await page.evaluate(findOutside), `${locale} at ${width}px`).toEqual([]);
      }
    }
  });
}
