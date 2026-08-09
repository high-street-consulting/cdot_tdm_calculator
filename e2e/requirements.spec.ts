// Enriched checks drawn from the Requirements doc (beyond the exercise scripts):
// UI-06 override indication, UI-07 info tooltips, OR-01/02 outputs, AC-03
// accessibility link, DG-01 in-app help, DG-02 methodology, plus the data-sources
// page. These are cross-engine so browser-specific UI regressions surface.

import { test, expect } from "@playwright/test";
import {
  gotoArea, gotoStrategyList, openFilterRail, selectTazs, openStrategy, setInput,
  STEAMBOAT_TAZS, STRATEGY, INPUT, escapeRe,
} from "./helpers";

test.describe("Requirements — UI / outputs / accessibility / docs", () => {
  test("UI-06: overriding a default shows a clear 'modified' affordance", async ({ page }) => {
    await gotoArea(page);
    await selectTazs(page, STEAMBOAT_TAZS);
    await openStrategy(page, STRATEGY.sharrows);
    // No reset control before the value is changed…
    // Accessible name is `Reset ${input.label} to default` (DetailView), so it
    // carries the same authored label — keep it sourced from INPUT too.
    const reset = page.getByRole("button", {
      name: new RegExp(`Reset ${escapeRe(INPUT.bikewayVmtShare)} to default`, "i"),
    });
    await expect(reset).toHaveCount(0);
    await setInput(page, INPUT.bikewayVmtShare, 25);
    // …and it appears once the value differs from the default.
    await expect(reset).toBeVisible();
  });

  test("UI-07: inputs carry contextual info tooltips", async ({ page }) => {
    await openStrategy(page, STRATEGY.transitFrequency);
    const info = page.locator(".info-i[data-tip]").first();
    await expect(info).toBeAttached();
    expect((await info.getAttribute("data-tip"))?.length ?? 0).toBeGreaterThan(0);
  });

  test("DG-01: header Help opens the Help & resources modal", async ({ page }) => {
    await page.goto("/#/area");
    await page.getByRole("button", { name: /Help/ }).click();
    await expect(page.getByRole("heading", { name: /Help & resources/ })).toBeVisible();
  });

  test("DG-04: Help links to the user guide, and the PDF actually serves", async ({ page, request }) => {
    await page.goto("/#/area");
    await page.getByRole("button", { name: /Help/ }).click();
    const link = page.getByRole("link", { name: /Open the full user guide/ });
    await expect(link).toBeVisible();

    // Fetch it rather than trusting the href: a missing asset behind a SPA
    // fallback answers 200 with the index.html shell, so only the magic bytes
    // prove a real PDF is being served.
    const res = await request.get((await link.getAttribute("href"))!);
    expect(res.status()).toBe(200);
    expect((await res.body()).subarray(0, 5).toString()).toBe("%PDF-");
  });

  test("DG-02 / navigation: Methodology and Data sources pages load", async ({ page }) => {
    await page.goto("/#/area");
    await page.getByRole("link", { name: /Methodology/ }).click();
    await expect(page).toHaveURL(/#\/methodology/);
    await expect(page.getByRole("heading", { level: 1 })).toBeVisible();

    await page.getByRole("link", { name: /Data sources/ }).click();
    await expect(page).toHaveURL(/#\/data/);
    await expect(page.getByRole("heading", { level: 1 })).toBeVisible();
  });

  test("AC-03: footer links to the CDOT accessibility page", async ({ page }) => {
    await page.goto("/#/strategies");
    const link = page.getByRole("link", { name: /Accessibility/ });
    await expect(link).toHaveAttribute("href", /codot\.gov\/.*accessibility/i);
  });

  test("UI-03: strategies are organized by category (picker filter)", async ({ page }) => {
    await gotoStrategyList(page); // closes the map overlay so the sidebar is clickable
    // On a phone the rail is a disclosure that starts closed; no-op on desktop.
    await openFilterRail(page);
    // Category chips in the sidebar act as filters.
    await expect(page.locator(".cat-nav button").first()).toBeVisible();
    const before = await page.locator(".product-card").count();
    await page.locator(".cat-nav button").filter({ hasText: /Transit/ }).first().click();
    const after = await page.locator(".product-card").count();
    expect(after).toBeLessThanOrEqual(before);
    expect(after).toBeGreaterThan(0);
  });
});

// MC-04 (documented citations): the catalog was migrated to the 2021 CAPCOA
// Handbook's single T- series, but the citations duplicated in the hand-written
// TypeScript were missed — the Methodology page still showed retired 2010 codes,
// and cited T-21 (Carshare) for a bike facility and T-29 (Reduce Transit Fares)
// for end-of-trip storage. Both would mislead a practitioner checking the work.
test.describe("Requirements — methodology citations", () => {
  test("MC-04: no retired 2010 CAPCOA codes are shown to users", async ({ page }) => {
    await page.goto("/#/methodology");
    await expect(page.getByRole("heading", { level: 1 })).toBeVisible();
    const body = await page.locator("body").innerText();
    expect(body.match(/\b(TRT|LUT)-\d+/g) ?? []).toHaveLength(0);
    // T-21 and T-29 are real measures, just not these ones.
    expect(body).not.toMatch(/bike_facility[\s\S]{0,80}T-21/);
    expect(body).not.toMatch(/end_of_trip[\s\S]{0,80}T-29/);
  });
});
