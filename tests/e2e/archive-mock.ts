/**
 * A mocked daily archive for the e2e tests: index.json, manifest.json, catalog.json
 * (schemaVersion 2), the rolling current.json and the image files of one day, served at the archive host the
 * page uses (colorverse-archive-<YYYY-MM>.pages.dev). The page reads everything
 * from here; there is no other category or item source.
 */

export interface MockCategory {
  key: string;
  group: string;
  title: string;
  description: string;
  keywords: string[];
  icon: string;
  order: number;
  featured: boolean;
}

export interface MockSubject {
  id: string;
  title: string;
  description: string;
  keywords: string[];
  // Styles baked for the subject; empty means the subject has no image today.
  styles: string[];
  // Styles held from an earlier day: they are in current.json (not in the day's manifest).
  olderStyles?: string[];
}

export interface MockArchiveSpec {
  categories: MockCategory[];
  subjects: Record<string, MockSubject[]>;
}

// --- category start ---
const category = (
  key: string,
  title: string,
  order: number,
  featured: boolean,
  icon: string
): MockCategory => ({
  key,
  group: key,
  title,
  description: `${title}: friendly pages to color.`,
  keywords: [title.split(" ")[0].toLowerCase(), "color"],
  icon,
  order,
  featured,
});
// --- category end ---

// --- subject start ---
const subject = (
  id: string,
  title: string,
  styles: string[] = ["classic", "kawaii"],
  olderStyles: string[] = []
) => ({
  id,
  title,
  description: `${title} in clean line art.`,
  keywords: [title.split(" ")[0].toLowerCase()],
  styles,
  olderStyles,
});
// --- subject end ---

/**
 * The default day: 3 categories, a few items each, one item without an image (it is
 * not in current.json, so it has no card). window-cat and moon-unicorn also hold one
 * style from an earlier day.
 * The array order is not the display order; the `order` field is.
 */
export const defaultSpec: MockArchiveSpec = {
  categories: [
    category("fantasy_unicorns", "Magic Realms", 1, true, "fas fa-hat-wizard"),
    category("animals_pets", "Animal Friends", 0, true, "fas fa-paw"),
    category("dinosaurs", "Dino Land", 2, false, "fas fa-bone"),
  ],
  subjects: {
    animals_pets: [
      subject("sunny-puppy", "Sunny Puppy"),
      subject("window-cat", "Window Cat", ["classic", "kawaii"], ["doodle"]),
      subject("bouncy-bunny", "Bouncy Bunny", ["classic"]),
      subject("shy-turtle", "Shy Turtle", []),
    ],
    fantasy_unicorns: [
      subject("moon-unicorn", "Moon Unicorn", ["classic", "kawaii"], ["mosaic"]),
      subject("little-dragon", "Little Dragon"),
    ],
    dinosaurs: [subject("tiny-trex", "Tiny Rex"), subject("volcano-day", "Volcano Day")],
  },
};

// --- slotRows start ---
function slotRows(spec: MockArchiveSpec) {
  const rows: Record<string, unknown>[] = [];
  for (const [group, subjects] of Object.entries(spec.subjects)) {
    for (const item of subjects) {
      for (const style of item.styles) {
        const key = `${group}/${item.id}__${style}`;
        rows.push({
          key,
          group,
          subjectId: item.id,
          style,
          tier: 1,
          status: "ok",
          file: `${key}.webp`,
          attempts: 1,
          reason: null,
        });
      }
    }
  }
  return rows;
}
// --- slotRows end ---

// --- olderDate start ---
/** The last day of the month before `month`: the day the older styles were baked. */
function olderDate(month: string) {
  const [year, mon] = month.split("-").map(Number);
  return new Date(Date.UTC(year, mon - 1, 0)).toISOString().slice(0, 10);
}
// --- olderDate end ---

// --- imageHost start ---
function imageHost(date: string) {
  return `https://colorverse-archive-${date.slice(0, 7)}.pages.dev`;
}
// --- imageHost end ---

// --- buildCurrent start ---
/** current.json: the newest image of every (subject, style) pair, with the model text. */
function buildCurrent(month: string, spec: MockArchiveSpec) {
  const latest = `${month}-01`;
  const older = olderDate(month);
  const images: Record<string, unknown> = {};
  const text: Record<string, Record<string, unknown>> = {};
  for (const [group, subjects] of Object.entries(spec.subjects)) {
    for (const item of subjects) {
      const pairs = [
        ...item.styles.map(style => ({ style, date: latest })),
        ...(item.olderStyles ?? []).map(style => ({ style, date: older })),
      ];
      for (const { style, date } of pairs) {
        const key = `${group}/${item.id}__${style}`;
        images[key] = {
          group,
          subjectId: item.id,
          style,
          date,
          url: `${imageHost(date)}/${date}/${key}.webp`,
        };
      }
      text[group] = text[group] ?? {};
      text[group][item.id] = {
        title: item.title,
        description: item.description,
        keywords: item.keywords,
        source: "model",
        date: latest,
      };
    }
  }
  return {
    version: 1,
    latestDate: latest,
    imageCount: Object.keys(images).length,
    images,
    text,
  };
}
// --- buildCurrent end ---

// --- buildArchive start ---
/** The files of the archive for one month: its first day is the day with content. */
export function buildArchive(month: string, spec: MockArchiveSpec = defaultSpec) {
  const date = `${month}-01`;
  const slots = slotRows(spec);
  const manifest = {
    schemaVersion: 2,
    date,
    configVersion: 1,
    complete: true,
    counts: { ok: slots.length, absent: 0 },
    slots,
  };
  const catalog = {
    schemaVersion: 2,
    date,
    categories: spec.categories.map(entry => ({ ...entry, source: "model" })),
    groups: Object.fromEntries(
      Object.entries(spec.subjects).map(([group, subjects]) => [
        group,
        Object.fromEntries(
          subjects.map(item => [
            item.id,
            {
              title: item.title,
              description: item.description,
              keywords: item.keywords,
              source: "model",
            },
          ])
        ),
      ])
    ),
  };
  const files = [
    { path: `${date}/manifest.json`, bytes: 1 },
    { path: `${date}/catalog.json`, bytes: 1 },
    ...slots.map(row => ({ path: `${date}/${row.file}`, bytes: 1 })),
  ];
  return { date, index: { files }, manifest, catalog, current: buildCurrent(month, spec) };
}
// --- buildArchive end ---

/** The month of an archive host name, or null when the host is not an archive. */
// --- archiveMonth start ---
export function archiveMonth(hostname: string): string | null {
  const match = /^colorverse-archive-(\d{4}-\d{2})\.pages\.dev$/.exec(hostname);
  return match ? match[1] : null;
}
// --- archiveMonth end ---
