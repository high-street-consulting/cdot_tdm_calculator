// WCAG 2.2 AA regression checks for the Mobikasa audit (2026-11-06) fixes.
// Each test names the audit finding(s) it pins. Two kinds of check:
//   - axe-core scans of every screen (Chromium-family engines only: axe's
//     results do not differ by engine and a scan of the WebGL map page is slow);
//   - behavioural checks axe cannot make (reflow, inert, keyboard paths,
//     live-region text, tooltip dismissal), run on every desktop engine.
// The map canvas (.esri-view-surface) is excluded from scans: its basemap labels
// are audit #5-6, a CDOT-approved exception (Light Gray Canvas, to match CDOT's
// maps; see docs/accessibility_remediation.md).

import { test, expect, type Page } from "@playwright/test";
import AxeBuilder from "@axe-core/playwright";
import {
  gotoArea, gotoStrategyList, openStrategy, selectTazs, projectAreaCount, waitForMapIdle,
  STEAMBOAT_TAZS, STRATEGY,
} from "./helpers";

const WCAG_TAGS = ["wcag2a", "wcag2aa", "wcag21a", "wcag21aa", "wcag22aa"];

async function expectNoAxeViolations(page: Page, exclude: string[] = []) {
  let builder = new AxeBuilder({ page }).withTags(WCAG_TAGS);
  for (const sel of exclude) builder = builder.exclude(sel);
  const { violations } = await builder.analyze();
  const summary = violations.map(
    (v) => `${v.id} (${v.nodes.length}): ${v.nodes.slice(0, 3).map((n) => n.target.join(" ")).join(" | ")}`,
  );
  expect(summary, "axe WCAG 2.2 AA violations").toEqual([]);
}

/** Keyboard-only and reflow checks assume a desktop pointer layout to start from. */
test.beforeEach(({ isMobile }) => {
  test.skip(Boolean(isMobile), "a11y checks run on the desktop projects");
});

test.describe("axe scans (WCAG 2.2 AA)", () => {
  test.beforeEach(({ browserName }) => {
    test.skip(browserName !== "chromium", "axe results are engine-independent; scan once");
  });

  test("Area", async ({ page }) => {
    await gotoArea(page);
    await waitForMapIdle(page);
    await expectNoAxeViolations(page, [".esri-view-surface"]);
  });

  test("Area with zones selected (zone list, baseline editor)", async ({ page }) => {
    await gotoArea(page);
    await selectTazs(page, STEAMBOAT_TAZS);
    await page.locator(".zone-list > summary").click();
    await expectNoAxeViolations(page, [".esri-view-surface"]);
  });

  test("Strategies", async ({ page }) => {
    await gotoStrategyList(page);
    await expectNoAxeViolations(page);
  });

  test("Strategy detail", async ({ page }) => {
    await openStrategy(page, STRATEGY.transitFrequency);
    await expectNoAxeViolations(page);
  });

  test("Results", async ({ page }) => {
    await gotoArea(page);
    await selectTazs(page, STEAMBOAT_TAZS);
    await openStrategy(page, STRATEGY.transitPass);
    await page.getByRole("button", { name: /Add to package/ }).first().click();
    await page.evaluate(() => { location.hash = "#/cart"; }); // same document: keep the basket
    await expect(page.getByRole("heading", { level: 1 })).toBeVisible();
    await expectNoAxeViolations(page);
  });

  test("Methodology and Data sources", async ({ page }) => {
    await page.goto("/#/methodology");
    await expect(page.getByRole("heading", { level: 1, name: /Methodology/i })).toBeVisible();
    await expectNoAxeViolations(page);
    await page.goto("/#/data");
    await expect(page.getByRole("heading", { level: 1 })).toBeVisible();
    await expectNoAxeViolations(page);
  });

  test("Help modal", async ({ page }) => {
    await page.goto("/#/area");
    await page.getByRole("button", { name: /Help/ }).click();
    await expect(page.getByRole("heading", { name: /Help & resources/ })).toBeVisible();
    await expectNoAxeViolations(page, [".esri-view-surface"]);
  });
});

test.describe("Page structure", () => {
  test("#11/#19: the strategy page is inert behind the map, and H1 is the first heading", async ({ page }) => {
    await gotoArea(page);
    await expect(page.locator(".route-outlet")).toHaveAttribute("inert", "");
    const first = await page.evaluate(() => {
      const h = [...document.querySelectorAll("h1,h2,h3,h4,h5,h6")].find(
        (el) => !el.closest("[inert]") && (el as HTMLElement).offsetParent !== null,
      );
      return h?.tagName;
    });
    expect(first).toBe("H1");

    await gotoStrategyList(page);
    await expect(page.locator(".route-outlet")).not.toHaveAttribute("inert", "");
  });

  test("#9/#10: header nav is a list of links", async ({ page }) => {
    await gotoArea(page);
    const items = page.locator(".hdr-nav ul > li");
    await expect(items).toHaveCount(3);
    await expect(page.locator(".hdr-nav").getByRole("link", { name: "Calculator" })).toHaveAttribute(
      "aria-current",
      "page",
    );
  });
});

test.describe("Reflow (#1 200% zoom, #2 400% zoom)", () => {
  // 1280x1024 at 200% = 640x512 CSS px; at 400% = 320x256.
  for (const size of [{ width: 640, height: 512 }, { width: 320, height: 256 }]) {
    test(`${size.width}x${size.height}: no horizontal scroll; header, H1 and footer reachable`, async ({ page }) => {
      await page.setViewportSize(size);
      await gotoArea(page);
      const m = await page.evaluate(() => {
        const de = document.documentElement;
        const main = document.querySelector("main")?.getBoundingClientRect();
        const footer = document.querySelector("footer")?.getBoundingClientRect();
        return {
          scrollW: de.scrollWidth,
          clientW: de.clientWidth,
          footerOverlapsMain: Boolean(main && footer && footer.top < main.bottom - 1),
        };
      });
      expect(m.scrollW, "page must not scroll sideways").toBeLessThanOrEqual(m.clientW + 1);
      expect(m.footerOverlapsMain, "footer must sit below main, not over it").toBe(false);

      for (const name of ["Calculator", "Methodology", "Data sources"]) {
        const link = page.locator(".hdr-nav").getByRole("link", { name, exact: true });
        await link.scrollIntoViewIfNeeded();
        await expect(link).toBeInViewport();
      }
      const h1 = page.getByRole("heading", { level: 1 });
      await h1.scrollIntoViewIfNeeded();
      await expect(h1).toBeInViewport();

      await gotoStrategyList(page);
      const sw = await page.evaluate(() => document.documentElement.scrollWidth - document.documentElement.clientWidth);
      expect(sw, "strategy page must not scroll sideways").toBeLessThanOrEqual(1);
    });
  }
});

test.describe("Map area by keyboard (#12-#16)", () => {
  test("#12/#13: the search source menu is out of the accessibility tree", async ({ page }) => {
    await gotoArea(page);
    await waitForMapIdle(page);
    const shown = await page.evaluate(() => {
      const d = document.querySelector(".map-search-host .esri-search__dropdown");
      return d ? getComputedStyle(d).display !== "none" : false;
    });
    expect(shown).toBe(false);
  });

  test("#14: a search with no results is announced", async ({ page }) => {
    await gotoArea(page);
    await waitForMapIdle(page);
    const input = page.getByPlaceholder(/Search address, place, or TAZ ID/i);
    await input.click();
    await input.fill("qzxqzxqzx");
    await page.keyboard.press("Enter");
    await expect(page.locator(".map-canvas-host > [role=status]")).toHaveText(/No results found/i, {
      timeout: 20_000,
    });
  });

  test("#16: a TAZ is added from the search box with the keyboard only", async ({ page }) => {
    await gotoArea(page);
    await waitForMapIdle(page);
    const id = STEAMBOAT_TAZS[0];
    const input = page.getByPlaceholder(/Search address, place, or TAZ ID/i);
    await input.focus();
    await page.keyboard.type(id, { delay: 50 });
    // Wait for the TAZ suggestion, then arrow down until it is the active item.
    const item = page.locator(".map-search-host calcite-autocomplete-item").filter({ hasText: new RegExp(`^\\s*${id}\\s*$`) });
    await expect(item.first()).toBeAttached({ timeout: 20_000 });
    for (let i = 0; i < 12; i++) {
      await page.keyboard.press("ArrowDown");
      if (await item.first().evaluate((el) => el.hasAttribute("active"))) break;
    }
    await page.keyboard.press("Enter");
    await expect.poll(() => projectAreaCount(page), { timeout: 30_000 }).toBe(1);
  });

  test("#16: Selected zones list removes one zone and keeps focus in the list", async ({ page }) => {
    await gotoArea(page);
    await selectTazs(page, STEAMBOAT_TAZS);
    const summary = page.locator(".zone-list > summary");
    await expect(summary).toHaveText(new RegExp(`${STEAMBOAT_TAZS.length} zones selected`));
    await summary.focus();
    await page.keyboard.press("Enter");
    const remove = page.locator(".zone-list li button");
    await expect(remove).toHaveCount(STEAMBOAT_TAZS.length);

    await remove.first().focus();
    await page.keyboard.press("Enter");
    await expect(remove).toHaveCount(STEAMBOAT_TAZS.length - 1);
    await expect.poll(() => projectAreaCount(page)).toBe(STEAMBOAT_TAZS.length - 1);
    await expect(page.locator(".zone-list [role=status]")).toHaveText(/Removed TAZ .+ zones selected/);
    expect(await page.evaluate(() => document.activeElement?.getAttribute("aria-label"))).toMatch(/^Remove TAZ/);
  });

  test("#15: baseline override field is labelled, described and reports invalid input", async ({ page }) => {
    await gotoArea(page);
    await selectTazs(page, STEAMBOAT_TAZS);
    const trigger = page.locator(".baseline-ov-trigger");
    await trigger.focus();
    await page.keyboard.press("Enter");
    const field = page.locator("#baseline-ov-input");
    await expect(field).toBeFocused();
    await expect(field).toHaveAttribute("aria-describedby", /baseline-ov-unit.*baseline-ov-hint/);
    await field.fill("-5");
    await expect(page.locator("#baseline-ov-error")).toBeVisible();
    await expect(field).toHaveAttribute("aria-invalid", "true");
    await page.locator(".baseline-ov-cancel").click();
    await expect(trigger).toBeFocused();
  });
});

test.describe("Strategy filters (#20-#23)", () => {
  test("category state, tag checkboxes and the announced result count", async ({ page }) => {
    await gotoStrategyList(page);
    await expect(page.locator('.cat-nav button[aria-pressed="true"]')).toHaveCount(1);
    const chip = page.locator(".tag-chip").first();
    const box = chip.locator("input[type=checkbox]");
    await box.focus();
    await page.keyboard.press("Space");
    await expect(box).toBeChecked();
    await page.keyboard.press("Space");
    await expect(box).not.toBeChecked();

    await page.locator("#shop-search-input").fill("zzzz-no-such-strategy");
    await expect(page.locator(".shop-main > [role=status]")).toHaveText(/No strategies match/, {
      timeout: 5_000,
    });
  });
});

test.describe("Info tooltips (#24)", () => {
  test("hoverable, and Esc dismisses without moving focus", async ({ page }) => {
    await openStrategy(page, STRATEGY.transitFrequency);
    const trigger = page.locator(".info-tip .info-i").first();
    await trigger.focus();
    const bubble = page.locator(".info-tip-bubble").first();
    await expect(bubble).toBeVisible();
    await page.keyboard.press("Escape");
    await expect(bubble).toBeHidden();
    await expect(trigger).toBeFocused();

    await trigger.blur();
    await trigger.hover();
    await expect(bubble).toBeVisible();
    const b = (await bubble.boundingBox())!;
    await page.mouse.move(b.x + b.width / 2, b.y + b.height / 2, { steps: 5 });
    await page.waitForTimeout(300); // longer than the close delay
    await expect(bubble).toBeVisible();
  });
});
