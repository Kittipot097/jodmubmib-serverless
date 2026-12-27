import AxeBuilder from "@axe-core/playwright";
import { expect, test, type Page } from "@playwright/test";

const ALICE_RECEIPT = "/documents/01KB4T1Q2W0000000000000001";

async function signIn(page: Page, user: "alice" | "bob") {
  await page.getByRole("link", { name: "Continue to sign in" }).click();
  await page.getByRole("link", { name: user }).click();
}

test("a visitor sees the sign-in page and nothing else", async ({ page }) => {
  await page.goto("/");
  await expect(page).toHaveURL("/sign-in");
  await expect(page.getByRole("heading", { level: 1, name: "Sign in" })).toBeVisible();
  await expect(page.getByRole("button", { name: "Sign out" })).toHaveCount(0);
  for (const colorScheme of ["light", "dark"] as const) {
    await page.emulateMedia({ colorScheme });
    const { violations } = await new AxeBuilder({ page }).analyze();
    expect(violations.map((v) => v.id)).toEqual([]);
  }
});

test("signing in returns to the page asked for, and tokens stay out of reach of scripts", async ({ page, context }) => {
  await page.goto(ALICE_RECEIPT);
  await signIn(page, "alice");
  await expect(page).toHaveURL(ALICE_RECEIPT);
  await expect(page.getByRole("heading", { level: 1, name: "Review receipt" })).toBeVisible();

  const cookies = (await context.cookies()).filter((c) => c.name.includes("jm_"));
  expect(cookies.map((c) => c.name).sort()).toEqual(["jm_access", "jm_refresh"]);
  expect(cookies.every((c) => c.httpOnly && c.sameSite === "Lax")).toBe(true);
  expect(await page.evaluate(() => document.cookie)).toBe("");
});

test("one user cannot see another user's receipt", async ({ page }) => {
  await page.goto("/");
  await signIn(page, "bob");
  await expect(page.getByRole("heading", { level: 1, name: "Next service" })).toBeVisible();
  await expect(page.getByText("Garage of alice")).toHaveCount(0);
  const res = await page.goto(ALICE_RECEIPT);
  expect(res?.status()).toBe(404);
});

test("an expired session is renewed without the user noticing", async ({ page, context }) => {
  await page.goto("/");
  await signIn(page, "alice");
  await expect(page.getByText("Garage of alice")).toBeVisible();
  await context.clearCookies({ name: "jm_access" }); // the browser drops it when it expires
  await page.reload();
  await expect(page.getByText("Garage of alice")).toBeVisible();
  expect((await context.cookies()).some((c) => c.name === "jm_access")).toBe(true);
});

test("signing out ends the session, also for someone who kept the refresh token", async ({ page, context }) => {
  await page.goto("/");
  await signIn(page, "alice");
  await expect(page.getByText("Garage of alice")).toBeVisible();
  const kept = (await context.cookies()).filter((c) => c.name === "jm_refresh");
  await page.getByRole("button", { name: "Sign out" }).click();
  await expect(page).toHaveURL("/sign-in");
  expect((await context.cookies()).filter((c) => c.name.includes("jm_"))).toEqual([]);

  await context.addCookies(kept);
  await page.goto("/");
  await expect(page).toHaveURL("/sign-in");
});

test("a callback this browser did not start is refused, and says so", async ({ page }) => {
  await page.goto("/auth/callback?code=stolen&state=forged");
  await expect(page).toHaveURL("/sign-in?error=failed");
  await expect(page.locator("#main").getByRole("alert")).toHaveText("Signing in did not complete. Please try again.");
});
