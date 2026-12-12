import { test as base, expect, type Page, type Route } from "@playwright/test";
import { archiveMonth, buildArchive, defaultSpec, type MockArchiveSpec } from "./archive-mock";

const image =
  '<svg xmlns="http://www.w3.org/2000/svg" width="100" height="100"><rect width="100" height="100" fill="white"/></svg>';

// Keep local E2E runs independent of CDN availability and billable worker APIs.
// `archive` is the day the mocked archive serves, or null for an archive with no day.
async function installLocalFixtures(page: Page, baseURL: string, archive: MockArchiveSpec | null) {
  const origin = new URL(baseURL).origin;
  await page.route("**/*", async route => {
    const url = new URL(route.request().url());
    if (url.origin === origin) {
      // Emulate a GitHub Pages mount while serving real files from the root.
      if (url.pathname.startsWith("/colorverse/")) {
        // A request the page cancels mid-way makes route.fetch/fulfill throw; that is not a failure.
        try {
          const response = await route.fetch({
            url: `${origin}${url.pathname.slice("/colorverse".length)}${url.search}`,
          });
          await route.fulfill({ response });
        } catch {
          await route.abort().catch(() => {});
        }
      } else {
        await route.continue();
      }
      return;
    }
    // The daily archive is the only content source: index.json, the day's manifest.json and
    // catalog.json, the rolling current.json, and the image files. With no archive every file is a 404.
    const month = archiveMonth(url.hostname);
    if (month) {
      await serveArchive(route, url, buildArchive(month, archive ?? defaultSpec), archive !== null);
    } else if (url.hostname === "cdn.tailwindcss.com") {
      await route.fulfill({ contentType: "application/javascript", body: "window.tailwind = {};" });
    } else if (url.pathname.includes("i18next")) {
      await route.fulfill({
        contentType: "application/javascript",
        body: `window.i18next = {
          language: "en", resources: {},
          async init(options) { this.language = options.lng; this.resources = options.resources; },
          async changeLanguage(language) { this.language = language; },
          t(key, params = {}) {
            const dict = this.resources[this.language]?.translation || {};
            let value = dict[key] || key.split(".").reduce((value, part) => value?.[part], dict) || key;
            for (const [name, replacement] of Object.entries(params)) {
              value = value.replaceAll("{{" + name + "}}", String(replacement));
            }
            return value;
          }
        };`,
      });
    } else if (route.request().resourceType() === "image") {
      await route.fulfill({ contentType: "image/svg+xml", body: image });
    } else if (route.request().resourceType() === "stylesheet") {
      await route.fulfill({ contentType: "text/css", body: ".hidden { display: none; }" });
    } else {
      await route.fulfill({ json: {} });
    }
  });
}

// --- serveArchive start ---
async function serveArchive(
  route: Route,
  url: URL,
  archive: ReturnType<typeof buildArchive>,
  available: boolean
) {
  const path = url.pathname;
  if (!available) {
    await route.fulfill({ status: 404, body: "not found" });
  } else if (path === "/index.json") {
    await route.fulfill({ json: archive.index });
  } else if (path === "/current.json") {
    await route.fulfill({ json: archive.current });
  } else if (path === `/${archive.date}/manifest.json`) {
    await route.fulfill({ json: archive.manifest });
  } else if (path === `/${archive.date}/catalog.json`) {
    await route.fulfill({ json: archive.catalog });
  } else if (/^\/\d{4}-\d{2}-\d{2}\/.+\.webp$/.test(path)) {
    await route.fulfill({ contentType: "image/svg+xml", body: image });
  } else {
    await route.fulfill({ status: 404, body: "not found" });
  }
}
// --- serveArchive end ---

export const test = base.extend<{ archive: MockArchiveSpec | null }>({
  archive: [defaultSpec, { option: true }],
  page: async ({ page, baseURL, archive }, use) => {
    await installLocalFixtures(page, baseURL!, archive);
    await use(page);
  },
});

export { expect };
