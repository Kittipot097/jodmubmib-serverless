import AxeBuilder from "@axe-core/playwright";
import { expect, test, type Page } from "@playwright/test";
import { DEMO_IDS, REMINDER_INTERVAL_KM } from "@jodmubmib/domain";

// WCAG 2.2 A and AA, the level the UI is built to. axe finds what can be checked by machine
// (roughly a third of the criteria); keyboard paths and announcements are checked by hand below.
const WCAG_TAGS = ["wcag2a", "wcag2aa", "wcag21a", "wcag21aa", "wcag22a", "wcag22aa"];

/** Scan in light and dark colour schemes: contrast differs between them. */
async function expectNoViolations(page: Page, state: string) {
  for (const colorScheme of ["light", "dark"] as const) {
    await page.emulateMedia({ colorScheme });
    const { violations } = await new AxeBuilder({ page }).withTags(WCAG_TAGS).analyze();
    const found = violations.map((v) => ({ rule: v.id, impact: v.impact, help: v.help, targets: v.nodes.map((n) => n.target) }));
    expect(found, `axe violations on ${state} (${colorScheme})`).toEqual([]);
  }
  await page.emulateMedia({ colorScheme: null });
}

// A 1×1 PNG: enough for the browser to decode, resize and re-encode.
const TINY_PNG = Buffer.from(
  "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg==",
  "base64",
);

// The last test confirms the sample receipt, so order matters.
test.describe.configure({ mode: "serial" });

test("home page has no WCAG violations", async ({ page }) => {
  await page.goto("/");
  await expect(page.getByRole("heading", { level: 1, name: "Next service" })).toBeVisible();
  await expectNoViolations(page, "home");
});

test("skip link is the first stop and moves keyboard focus into the main content", async ({ page }) => {
  await page.goto("/");
  await page.keyboard.press("Tab");
  const skip = page.getByRole("link", { name: "Skip to main content" });
  await expect(skip).toBeFocused();
  await expect(skip).toBeInViewport();

  await page.keyboard.press("Enter");
  await page.keyboard.press("Tab");
  // The first control inside <main>, past the header link.
  await expect(page.getByLabel("Receipt photo")).toBeFocused();
});

test("upload problems are announced, not only shown", async ({ page }) => {
  await page.goto("/");
  const alert = page.locator("#main").getByRole("alert").filter({ hasText: /\S/ });

  await page.getByRole("button", { name: "Upload receipt" }).click();
  await expect(alert).toHaveText("Choose a photo of a receipt first.");

  // The in-memory store has no bucket, so the server action refuses with a message.
  await page.getByLabel("Receipt photo").setInputFiles({ name: "receipt.png", mimeType: "image/png", buffer: TINY_PNG });
  await page.getByRole("button", { name: "Upload receipt" }).click();
  await expect(alert).toContainText("Uploading needs the AWS backend");
  await expectNoViolations(page, "home with an upload error");
});

test("review a receipt with the keyboard only, fixing a field the server rejected", async ({ page }) => {
  await page.goto("/");
  const review = page.getByRole("link", { name: "Review receipt from 2026-11-28" });
  await review.focus();
  await page.keyboard.press("Enter");
  await expect(page).toHaveURL(`/documents/${DEMO_IDS.needsReview}`);
  await expect(page.getByRole("heading", { level: 1, name: "Review receipt" })).toBeVisible();
  await expectNoViolations(page, "review");

  // Invalid odometer: the server says which field and why, and the field points at the message.
  const odometer = page.getByLabel("Odometer (km)");
  await odometer.fill("52,310 km");
  await odometer.press("Enter");
  await expect(page.locator("#main").getByRole("alert")).toContainText("Please fix the highlighted fields.");
  await expect(odometer).toHaveAttribute("aria-invalid", "true");
  await expect(odometer).toHaveAccessibleDescription(/Required for your next-service reminder.+\S/);
  await expectNoViolations(page, "review with a field error");

  await odometer.fill("52310");
  await odometer.press("Enter");

  // Confirmed: back on the list, and the reminder now counts from this service.
  await expect(page).toHaveURL("/");
  const due = (52_310 + REMINDER_INTERVAL_KM).toLocaleString("en-GB");
  await expect(page.getByRole("region", { name: "Next service" })).toContainText(`Due at ${due} km`);
  await expect(page.getByRole("link", { name: /^Review receipt/ })).toHaveCount(0);
});
