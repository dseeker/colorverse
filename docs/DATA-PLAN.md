# ColorVerse data plan (decisions, 2026-12-11)

Decided by the owner's instruction "make all the decisions and plan".

## Decisions

1. **One item id everywhere: the archive subject id** (`dog`, `dino-volcano`). The
   site's positional LLM keys (`<category>_item_N`) are kept only for the archive-down
   fallback and are no longer the route key in archive mode.
2. **One category module.** `src/shared/categories.js` is the only place that defines
   a category: key, title, description, keywords, archive group (or `null`), order.
   The copies in `app.js` and `workers/shared/constants.js` are removed.
3. **One style module.** `src/shared/prompts.js` (`COLORING_STYLES`) is the only style
   list. `app.js` imports it. Its copy is removed.
4. **Versioned JSON.** `catalog.json` and `manifest.json` carry `schemaVersion: 1`.
   Browser loaders reject any other version and fall back, with a console warning.
5. **Text fields are kept.** The bake's `description` and `keywords` are passed through
   to the archive `catalog.json` and shown on item pages (description) and used by
   search (keywords). The `"<title> coloring page"` stand-in is removed.
6. **Caching.** JSON revalidates (done, commit 1508724). Images stay immutable.
7. **Text rerun.** No rerun until the daily neuron allowance resets. The automatic
   pass at 00:00 UTC is the test. The admin route stays for later use.
8. **Validation.** One validator (`src/shared/schema.js`) checks catalog and manifest
   shapes and is used by the browser loaders and by `scripts/bake-pull.js`.

## Owner rule (2026-12-11): everything comes from the generated daily JSON

- The day's `catalog.json` is the only source of categories, titles, descriptions,
  keywords, icons, featured flags and item names. Nothing about categories is written
  in code (no category list, no icon map, no sample text, no fallback category block).
- `src/shared/bake-config.js` holds generation inputs only: group keys, subjects and
  prompts. The generation groups are the 12 bake groups plus seasonal.
- The bake's text step writes a `categories` array into the day's catalog: one entry
  per group (key, group, title, description, keywords, icon, order, featured). `icon`
  is a Font Awesome class validated by schema.js; `featured` is true for the first six
  categories in order.
- The browser builds its site data from the loaded day's catalog. The old LLM site
  catalog (Worker `/data`) is no longer read for categories.
- When no valid day exists, the page shows an empty state. There is no code fallback.

## Phases

- **Phase 1 (now):** decisions 2, 3, 4, 5 and 8. Tests for each.
- **Phase 2:** unify the item source. Archive mode is the only source of category
  items. Search and favourites use subject ids. Remove the positional-key lookups.
- **Phase 3:** completeness fields: slug (the subject id), `firstBaked`, `alt`, `level`,
  `season`, `related` (same category), SEO title and description on item and category
  pages, a sitemap with real URLs.
- **Phase 4:** the archive catalog becomes the single JSON the site reads for items
  and categories. Retire `site-data.json` and the content API's category generation.

## Not in scope

- Changing the image prompts or the style rules.
- Changing the daily plan (349 slots).
