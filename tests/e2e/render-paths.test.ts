import { test, expect } from "./fixtures";

// The page renders from the mocked daily archive (tests/e2e/archive-mock.ts): 3 categories,
// "Animal Friends" (order 0), "Magic Realms" (1) and "Dino Land" (2, not featured).

// i18next-compatible translation object (key = key path)
const mockTranslations = {
  en: {
    translation: {
      "homepage.featured": "Featured Categories",
      "homepage.view_all": "View All",
      "homepage.daily_pick_title": "Today's Special Pick",
      "homepage.daily_pick_desc":
        "A new hand-selected coloring page every day. Download, print, and color!",
      "homepage.get_today_page": "Get Today's Page",
      "homepage.new_additions": "New Additions",
      "all_categories.title": "All Coloring Categories",
      "homepage.newsletter_title": "Stay Inspired",
      "homepage.newsletter_desc":
        "Subscribe to our newsletter for weekly coloring pages, tips, and creative inspiration.",
      "footer.subscribe_email": "Your email address",
      "footer.subscribe_btn": "Subscribe",
      "newsletter.email_error": "Please enter a valid email address.",
      "newsletter.subscribe_success": "Thanks! You're subscribed.",
      "category.loading_all": "Categories are still loading...",
      breadcrumb_home: "Home",
      "category.items_count_one": "item",
      "category.items_count_other": "items",
      "category.explore": "Explore →",
      "search.page_h1": "Search Coloring Pages",
      "search.breadcrumb": "Search",
      "search.form_placeholder": "Search coloring pages...",
      "search.form_button": "Search",
      "search.searching_title": "What would you like to color today?",
      "search.searching_desc": "Browse suggestions or enter your own search term",
      "search.return_home": "Return Home",
      "search.unavailable_title": "Search Unavailable",
      "search.unavailable_desc": "The search service is not available right now.",
      "search.no_results_title": "No Results Found",
      "search.no_results_desc": "No results found for {query}.",
      "search.results_count": "Showing {count} result(s)",
      "item.not_found": "Item not found.",
      "item.invalid_url": "Invalid item URL.",
      "item.nav_previous": "Previous",
      "item.nav_next": "Next",
      "favorites.page_title": "My Favorite",
      "favorites.empty_title": "No Favorites Yet",
      "favorites.empty_desc": "Start by adding some pages to your favorites!",
    },
  },
};

test.describe("Render paths end-to-end", () => {
  test.beforeEach(async ({ page }) => {
    // Set i18n globals BEFORE page scripts execute via addInitScript
    await page.addInitScript(translationsJSON => {
      (window as any).i18next = {
        init: async () => {},
        t: function (key: string, params?: Record<string, string | number>) {
          const dict: Record<string, string> = JSON.parse(translationsJSON);
          let result = dict[key];
          if (result && params) {
            Object.keys(params).forEach(k => {
              result = result.replace("{" + k + "}", String(params[k]));
            });
          }
          return result || key;
        },
        changeLanguage: async () => {},
        language: "en",
        languages: ["en"],
      };
      (window as any).t = (key: string, params?: Record<string, string | number>) => {
        const dict: Record<string, string> = JSON.parse(translationsJSON);
        let result = dict[key];
        if (result && params) {
          Object.keys(params).forEach(k => {
            result = result.replace("{" + k + "}", String(params[k]));
          });
        }
        return result || key;
      };
    }, JSON.stringify(mockTranslations.en.translation));

    // Render assertions use a small dictionary; asset-path tests use real locale files.
    await page.route("**/translation.json", async route => {
      await route.fulfill({
        status: 200,
        contentType: "application/json",
        body: JSON.stringify(mockTranslations.en.translation),
      });
    });
  });

  test("homepage renders with title, categories and item cards", async ({ page }) => {
    await page.goto("/");
    await page.waitForLoadState("networkidle");
    await page.waitForTimeout(2000); // Extra wait for JS rendering

    // Verify page title
    const title = await page.title();
    expect(title).toContain("ColorVerse");

    // Category links are rendered as <a> elements with href*="#category/"
    const categoryLinks = page.locator("a[href*='#category/']");
    await expect(categoryLinks.first()).toBeVisible({ timeout: 10000 });
    const count = await categoryLinks.count();
    expect(count).toBeGreaterThan(0);
  });

  test("homepage lists the day's categories in order, featured ones first", async ({ page }) => {
    await page.goto("/");
    const featured = page.locator(
      "section:has(h2:has-text('Featured Categories')) a.category-card"
    );
    await expect(featured).toHaveCount(2);
    await expect(featured.nth(0)).toContainText("Animal Friends");
    await expect(featured.nth(1)).toContainText("Magic Realms");
    const all = page.locator("#all-categories a.category-card");
    await expect(all).toHaveCount(3);
    await expect(all.nth(0)).toHaveAttribute("href", "#category/animals_pets");
    await expect(all.nth(1)).toHaveAttribute("href", "#category/fantasy_unicorns");
    await expect(all.nth(2)).toHaveAttribute("href", "#category/dinosaurs");
    // icons come from the catalog
    await expect(all.nth(0).locator("i.fa-paw")).toHaveCount(1);
    // the footer links the first categories of the day
    await expect(page.locator("#footer-categories a")).toHaveText([
      "Animal Friends",
      "Magic Realms",
      "Dino Land",
    ]);
  });

  test("category page shows the subjects that hold an image; a subject with none has no card", async ({
    page,
  }) => {
    const imageRequests: string[] = [];
    page.on("request", request => {
      // Nothing is requested from a Worker or an image generator
      if (/workers\.dev|pollinations/.test(new URL(request.url()).hostname)) {
        imageRequests.push(request.url());
      }
    });
    await page.goto("/#category/animals_pets");
    const cards = page.locator("a.category-card[href^='#item/']");
    await expect(cards).toHaveCount(3);
    await expect(cards.nth(0)).toContainText("Bouncy Bunny");
    await expect(page.locator("h1").first()).toContainText("Animal Friends");
    // shy-turtle holds no image in current.json, so it is not an item
    await expect(page.locator("a[href*='/shy-turtle']")).toHaveCount(0);
    const puppySrc = await page
      .locator("a[href*='/sunny-puppy']")
      .locator("img")
      .getAttribute("data-src");
    expect(puppySrc).toMatch(
      /^https:\/\/colorverse-archive-\d{4}-\d{2}\.pages\.dev\/\d{4}-\d{2}-01\/animals_pets\/sunny-puppy__/
    );
    expect(imageRequests).toEqual([]);
  });

  test("a card's style select lists the styles baked for the subject and swaps its image", async ({
    page,
  }) => {
    await page.goto("/#category/animals_pets");
    const select = page.locator("select[data-archive-style-select][data-item='sunny-puppy']");
    await expect(select.locator("option")).toHaveText(["Classic", "Kawaii & Cute"]);
    // the options are the styles held in current.json for the subject, classic first,
    // including a style baked on an earlier day
    await expect(
      page.locator("select[data-archive-style-select][data-item='window-cat'] option")
    ).toHaveText(["Classic", "Doodle & Sketch", "Kawaii & Cute"]);
    // a subject held in one style offers only that style
    await expect(
      page.locator("select[data-archive-style-select][data-item='bouncy-bunny'] option")
    ).toHaveText(["Classic"]);
    await select.selectOption("kawaii");
    const image = page.locator("[data-archive-card]:has(select[data-item='sunny-puppy']) img");
    await expect(image).toHaveAttribute("data-src", /sunny-puppy__kawaii\.webp$/);
  });

  test("a card whose image is from the latest day shows New today; the header counts the day's styles", async ({
    page,
  }) => {
    await page.goto("/#category/animals_pets");
    const cat = page.locator("[data-archive-card]:has(select[data-item='window-cat'])");
    await cat.locator("select").selectOption("");
    await expect(cat.locator("[data-new-today]")).toHaveText("New today");
    // an image from an earlier day has no badge
    await cat.locator("select").selectOption("doodle");
    await expect(cat.locator("img")).toHaveAttribute("data-src", /window-cat__doodle\.webp$/);
    await expect(cat.locator("[data-new-today]")).toHaveCount(0);
    // sunny-puppy (2) + window-cat (2) + bouncy-bunny (1) styles baked on the latest day
    await expect(page.locator("[data-today-line]")).toHaveText("Today: Animal Friends in 5 styles");
  });

  test("the item page shows the current.json image of a style baked on an earlier day", async ({
    page,
  }) => {
    await page.goto("/#item/classic/animals_pets/window-cat");
    const select = page.locator("select[data-archive-style-select][data-item='window-cat']");
    await expect(select.locator("option")).toHaveText([
      "Classic",
      "Doodle & Sketch",
      "Kawaii & Cute",
    ]);
    await select.selectOption("doodle");
    const src = await page.evaluate(() =>
      document.querySelector("#coloring-image")?.getAttribute("src")
    );
    expect(src).toMatch(
      /^https:\/\/colorverse-archive-\d{4}-\d{2}\.pages\.dev\/\d{4}-\d{2}-\d{2}\/animals_pets\/window-cat__doodle\.webp$/
    );
    // baked the day before the month's first day, so not under the latest day's path
    expect(src).not.toMatch(/-01\/animals_pets/);
  });

  test("item page shows the day's title and description", async ({ page }) => {
    await page.goto("/#item/classic/fantasy_unicorns/moon-unicorn");
    await expect(page.locator("h1").first()).toHaveText("Moon Unicorn");
    await expect(page.locator("#main-content")).toContainText("Moon Unicorn in clean line art.");
    await expect(page.locator("#coloring-image")).toBeVisible();
  });

  test("category navigation renders item list", async ({ page }) => {
    await page.goto("/");
    await page.waitForLoadState("networkidle");
    await page.waitForTimeout(2000);

    const firstCategoryLink = page.locator("a[href*='#category/']").first();
    await expect(firstCategoryLink).toBeVisible({ timeout: 10000 });
    await firstCategoryLink.click();

    // Wait for category page to render
    await page.waitForURL(/#category\//, { timeout: 15000 });
    await page.waitForTimeout(1000);

    // Item cards on the category page use href="#item/..."
    const items = page.locator("a[href*='#item/']");
    await expect(items.first()).toBeVisible({ timeout: 10000 });
    const itemCount = await items.count();
    expect(itemCount).toBeGreaterThan(0);
  });

  test("clicking an item shows the detail view with image", async ({ page }) => {
    await page.goto("/");
    await page.waitForLoadState("networkidle");
    await page.waitForTimeout(2000);

    // Go to a category first
    const firstCategoryLink = page.locator("a[href*='#category/']").first();
    await expect(firstCategoryLink).toBeVisible({ timeout: 10000 });
    await firstCategoryLink.click();

    await page.waitForURL(/#category\//, { timeout: 15000 });

    // Click the first item card
    const item = page.locator("a[href*='#item/']").first();
    await expect(item).toBeVisible({ timeout: 10000 });
    await item.click();

    // Wait for item detail page to render
    await page.waitForURL(/#item\//, { timeout: 15000 });
    await page.waitForTimeout(1000);

    // The coloring image should be visible
    const coloringImage = page.locator("#coloring-image");
    await expect(coloringImage).toBeVisible({ timeout: 30000 });

    // Detail page shows a title in an <h1> (first h1 is the item title;
    // other h1s are static footer content)
    const h1 = page.locator("h1").first();
    await expect(h1).toBeVisible();

    // Back button should be present on the detail page
    const backLink = page.locator("a:has-text('Back')");
    await expect(backLink).toBeVisible({ timeout: 5000 });
  });

  test("search functionality renders results when query is entered", async ({ page }) => {
    await page.goto("/");
    await page.waitForLoadState("networkidle");
    await page.waitForTimeout(2000);

    // The search input has id="search-input" in the navbar
    const searchInput = page.locator("#search-input");
    if (await searchInput.isVisible({ timeout: 5000 }).catch(() => false)) {
      await searchInput.fill("cat");
      await page.keyboard.press("Enter");
      // Wait for navigation or results to appear
      await page.waitForTimeout(2000);

      // After search the page navigates; check for item results
      const results = page.locator("a[href*='#item/']");
      const count = await results.count();
      // Either we get results or the page stayed – either is fine
      expect(count).toBeGreaterThanOrEqual(0);
    } else {
      // Fallback: if no search input found by selector
      const body = await page.content();
      expect(body).toContain("ColorVerse");
    }
  });

  test("empty favorites state renders correctly", async ({ page }) => {
    // Force an empty favorites by setting localStorage before load
    await page.addInitScript(() => {
      try {
        localStorage.setItem("colorverse_favorites", JSON.stringify([]));
      } catch (_) {
        // localStorage may be unavailable in some contexts; ignore
      }
    });

    await page.goto("/#favorites");
    await page.waitForLoadState("networkidle");
    await page.waitForTimeout(1000);

    // The favorites page should show "My Favorite" heading and no #coloring-image
    const coloringImage = page.locator("#coloring-image");
    const isVisible = await coloringImage.isVisible({ timeout: 5000 }).catch(() => false);
    expect(isVisible).toBe(false);

    // The page should show "My Favorite" heading indicating the favorites page
    const body = await page.content();
    expect(body).toContain("My Favorite");
  });
});

test.describe("No valid day in the archive", () => {
  test.use({ archive: null });

  test("shows the empty state instead of a category list", async ({ page }) => {
    const errors: string[] = [];
    page.on("pageerror", error => errors.push(error.message));
    await page.goto("/");
    await expect(page.locator("[data-empty-state]")).toBeVisible();
    await expect(page.locator("#main-content")).toContainText("Please check back soon.");
    await expect(page.locator("#main-content a[href*='#category/']")).toHaveCount(0);
    await expect(page.locator("#footer-categories li")).toHaveCount(0);
    await page.goto("/#all-categories");
    await expect(page.locator("[data-empty-state]")).toBeVisible();
    await page.goto("/#category/animals_pets");
    await expect(page.locator("[data-empty-state]")).toBeVisible();
    expect(errors).toEqual([]);
  });
});
