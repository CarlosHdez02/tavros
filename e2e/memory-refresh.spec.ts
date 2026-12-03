import { expect, type Page, test } from "@playwright/test";

/**
 * Memory and the scheduled refresh, in a real browser.
 *
 * On the gym TV the browser kept reporting the old (high) memory number for a
 * while after a refresh, which made the page warn and refresh itself over and
 * over. The page no longer reacts to that number: it refreshes at the end of a
 * loop instead.
 */

const LIMIT_MB = 347;
const HEAP_KEY = "e2e:heapMB";

function carouselPayload() {
  const all = [
    {
      id: 1,
      type: "table",
      title: "T1",
      description: "",
      youtubeLink: null,
      durationSeconds: 2,
    },
    {
      id: 2,
      type: "gallery",
      title: "G1",
      description: "",
      youtubeLink: null,
      durationSeconds: 2,
    },
    {
      id: 3,
      type: "table",
      title: "T2",
      description: "",
      youtubeLink: null,
      durationSeconds: 2,
    },
  ];
  return {
    success: true,
    data: {
      table: all.filter((r) => r.type === "table"),
      videos: [] as unknown[],
      gallery: all.filter((r) => r.type === "gallery"),
      all,
    },
  };
}

interface Harness {
  reports: Array<Record<string, unknown>>;
  loads: () => number;
  pageErrors: string[];
}

/** Mocks the APIs, counts page loads and lets the test decide the memory reading. */
async function setup(page: Page, initialHeapMB: number): Promise<Harness> {
  const reports: Array<Record<string, unknown>> = [];
  const pageErrors: string[] = [];
  let loads = 0;

  await page.route("**/api/videos", (route) =>
    route.fulfill({
      status: 200,
      contentType: "application/json",
      body: JSON.stringify(carouselPayload()),
    }),
  );
  // Never reaches the real endpoint, so no Slack message is sent from tests
  await page.route("**/api/telemetry", async (route) => {
    reports.push(route.request().postDataJSON());
    await route.fulfill({
      status: 200,
      contentType: "application/json",
      body: JSON.stringify({ ok: true, alerted: false }),
    });
  });
  await page.route("**/api/checkin/**", (route) =>
    route.fulfill({
      status: 404,
      contentType: "application/json",
      body: JSON.stringify({ error: "No data available" }),
    }),
  );
  await page.route("**/health", (route) =>
    route.fulfill({ status: 200, body: "ok" }),
  );

  page.on("pageerror", (err) => pageErrors.push(err.message));
  page.on("load", () => {
    loads++;
  });

  // The reading lives in localStorage so it survives the refresh, like the
  // browser's own stale number does.
  await page.addInitScript(
    ({ key, initial, limit }) => {
      if (localStorage.getItem(key) === null) {
        localStorage.setItem(key, String(initial));
      }
      const MB = 1024 * 1024;
      Object.defineProperty(performance, "memory", {
        configurable: true,
        get: () => ({
          usedJSHeapSize: Number(localStorage.getItem(key)) * MB,
          totalJSHeapSize: Number(localStorage.getItem(key)) * MB,
          jsHeapSizeLimit: limit * MB,
        }),
      });
    },
    { key: HEAP_KEY, initial: initialHeapMB, limit: LIMIT_MB },
  );

  return {
    reports,
    pageErrors,
    loads: () => loads,
  };
}

const root = (page: Page) => page.getByTestId("carousel-root");

async function expectCarouselRunning(page: Page) {
  await root(page).waitFor({ state: "visible", timeout: 30_000 });
  const first = await root(page).getAttribute("data-carousel-index");
  await expect(root(page)).not.toHaveAttribute(
    "data-carousel-index",
    first ?? "",
    {
      timeout: 15_000,
    },
  );
}

test.describe("Memory and the scheduled refresh", () => {
  test.setTimeout(180_000);

  test("high memory reading: no alert, no refresh, no refresh loop — the carousel just keeps running", async ({
    page,
  }) => {
    // 326 of 347 MB from the first second, like the TV right after a refresh
    const h = await setup(page, 326);
    await page.goto("/");
    await expectCarouselRunning(page);

    await page.waitForTimeout(100_000); // 3 heartbeats
    expect(h.reports, "no alerts").toHaveLength(0);
    expect(h.loads(), "no refreshes").toBe(1);
    await expectCarouselRunning(page);
    expect(h.pageErrors).toEqual([]);
  });

  test("scheduled refresh: after 1 hour the page refreshes once, at the first slide, and carries on", async ({
    page,
  }) => {
    const h = await setup(page, 10);
    await page.clock.install();
    await page.goto("/");
    await root(page).waitFor({ state: "visible", timeout: 30_000 });

    // 50 minutes in: still the same page
    await page.clock.fastForward("50:00");
    await page.clock.runFor(10_000);
    expect(h.loads()).toBe(1);
    await expect(root(page)).toBeVisible();

    // Past 1 hour: refreshes at the end of the loop
    await page.clock.fastForward("15:00");
    for (let i = 0; i < 20 && h.loads() < 2; i++) {
      await page.clock.runFor(1_000).catch(() => {
        // the page is navigating
      });
      await page.waitForTimeout(250);
    }
    expect(h.loads()).toBe(2);

    await root(page).waitFor({ state: "visible", timeout: 30_000 });
    await expect(root(page)).toHaveAttribute("data-carousel-index", "0");
    await page.clock.runFor(2_100);
    await expect(root(page)).toHaveAttribute("data-carousel-index", "1");
    expect(h.reports, "a scheduled refresh is not an alert").toHaveLength(0);
    expect(h.pageErrors).toEqual([]);
  });
});
