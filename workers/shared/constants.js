import { contentCategories } from "../../src/shared/categories.js";

export const CACHE_DURATIONS = {
  IMAGE: 604800,
  CONTENT: 86400,
  CATEGORY: 86400,
};

export const REGENERATION_CYCLE = {
  HOURS: 48,
  MS: 48 * 60 * 60 * 1000,
};

export const POLLINATIONS_CONFIG = {
  IMAGE_BASE_URL: "https://gen.pollinations.ai/image",
  TEXT_BASE_URL: "https://gen.pollinations.ai/v1/chat/completions",
  // Default model used by build.js for catalog/image generation.
  // Image-proxy worker uses the new CF AI -> Pollinations fallback chain instead.
  DEFAULT_MODEL: "microsoft/mai-image-2.6-flash",
  TIMEOUT: 30000,
};

// Gemini text model used by the content-api worker (catalog fallback and proxy
// default). Keep in sync with the client list in src/modules/aiProviders.js.
// gemini-2.0-flash was shut down 2026-06-01; per
// https://ai.google.dev/gemini-api/docs/deprecations (checked 2026-10-31) this
// replacement has no announced shutdown date.
export const GEMINI_TEXT_MODEL = "gemini-3.6-flash";

// Visitor-triggered CF Workers AI is off (ONDEMAND_NEURONS_PER_DAY = 0). The daily bake
// uses flux-2-klein-4b at 26.05 neurons per 512 px image (plan v4).
export const CF_AI_MODEL = "@cf/black-forest-labs/flux-2-klein-4b";

// Neuron budget for visitor-triggered CF AI image calls per day. 0 = off: the
// daily bake owns the whole free pool (prebake-plan-v4 section 1, risk R8).
export const ONDEMAND_NEURONS_PER_DAY = 0;

// Fallback: Pollinations (Bearer auth, ~1s response time vs 5s for ?key=)
export const POLLINATIONS_MODEL_FALLBACKS = [
  "microsoft/mai-image-2.6-flash", // MAI-flash (12s, user-preferred quality)
  "microsoft/mai-image-2.6", // MAI full (25s, highest quality)
  "black-forest-labs/flux.1-schnell", // Pollinations Flux (4s, fast fallback)
];

export const PLACEHOLDER_SVG = `<svg xmlns="http://www.w3.org/2000/svg" width="400" height="400" viewBox="0 0 400 400">
  <rect width="400" height="400" fill="#f0f0f0"/>
  <text x="50%" y="45%" font-size="16" text-anchor="middle" fill="#999" font-family="sans-serif">Image Loading...</text>
  <text x="50%" y="55%" font-size="12" text-anchor="middle" fill="#ccc" font-family="sans-serif">Please wait or refresh</text>
</svg>`;

export const ERROR_SVG = `<svg xmlns="http://www.w3.org/2000/svg" width="400" height="400" viewBox="0 0 400 400">
  <rect width="400" height="400" fill="#fff0f0"/>
  <text x="50%" y="45%" font-size="16" text-anchor="middle" fill="#c00" font-family="sans-serif">Image Error</text>
  <text x="50%" y="55%" font-size="12" text-anchor="middle" fill="#999" font-family="sans-serif">Click to retry</text>
</svg>`;

// Derived from src/shared/categories.js (the one category definition).
export const CATEGORY_KEYS = contentCategories().map(category => category.key);

/**
 * Difficulty levels for category complexity.
 *
 * @type {["easy" | "medium" | "hard", "easy" | "medium" | "hard", "easy" | "medium" | "hard"]}
 */
export const DIFFICULTY_LEVELS = ["easy", "medium", "hard"];

/**
 * Full category definitions (title, description, keywords, difficulty).
 *
 * Single source of truth shared by build.js (catalog generation), the
 * content-api worker (catalog responses), and the client. Ported from the
 * CATEGORIES table in build.js — keep in sync if a category changes.
 *
 * @typedef {Object} CategoryDef
 * @property {string} title - Display title
 * @property {string} description - Human-facing description
 * @property {string[]} keywords - Search keywords (lowercase, trimmed, deduplicated)
 * @property {"easy" | "medium" | "hard"} difficulty - Visual complexity level
 */

/** @type {Record<string, Omit<CategoryDef, "title" | "description" | "keywords">>} */
const CATEGORY_EXTRAS = {
  animals: {
    difficulty: "medium",
    subjects: [
      "sleeping cat in a sunbeam",
      "birdhouse with a visiting finch",
      "puppy wagging its tail",
      "bunny hiding in clovers",
      "snail with a spiral rainbow shell",
      "dolphin leaping over waves",
      "turtle resting on pebbles",
      "lion with a flowing mane",
      "owl among branches",
      "elephant walking in long grass",
      "koi fish with swirl patterns",
      "monkey swinging on vines",
      "zebra at a waterhole",
      "wolf under moonlight",
      "butterfly in a flower garden",
      "peacock displaying feathers",
      "hedgehog on a bed of leaves",
      "giraffe with friendly spots",
      "alligator by a swamp",
      "fox in an autumn thicket",
    ],
  },
  fantasy: {
    difficulty: "medium",
    subjects: [
      "dragon perched on a crystal tower",
      "unicorn drinking from an enchanted pool",
      "wizard casting a starlight spell",
      "fairy ring of mushrooms at moonlight",
      "castle floating on a cloud",
      "phoenix rising over a volcano",
      "mermaid combing hair on a rock",
      "knight facing a griffin",
      "enchanted forest with glowing trees",
      "crystal dragon egg hatching",
      "witch brewing potions in a hut",
      "pegasus flying over mountains",
      "troll guarding a bridge",
      "magic book with pages turning",
      "elf archer in a glade",
      "sea serpent in a storm",
      "giant carrying a castle",
      "enchanted rose under glass",
      "fire salamander in lava",
      "celestial chariot of the moon",
    ],
  },
  mandalas: {
    difficulty: "hard",
  },
  vehicles: {
    difficulty: "medium",
  },
  nature: {
    difficulty: "medium",
  },
  food: {
    difficulty: "easy",
  },
  space: {
    difficulty: "medium",
    subjects: [
      "saturn with its rings",
      "astronaut planting a flag on the moon",
      "rocket launching through clouds",
      "galaxy spiral with stardust",
      "comet streaking past earth",
      "alien landscape with two moons",
      "space station orbiting earth",
      "meteor shower over mountains",
      "rover exploring mars",
      "nebula with newborn stars",
      "black hole bending light",
      "constellation of a hunter",
      "lunar lander on the surface",
      "satellite dish array",
      "solar flare eruption",
      "ice rings of a distant planet",
      "asteroid belt mining",
      "cosmic whale swimming in stars",
      "telescope on a hilltop",
      "planets aligned in a row",
    ],
  },
  abstract: {
    difficulty: "medium",
  },
  flowers: {
    difficulty: "medium",
  },
  ocean: {
    difficulty: "medium",
  },
  dinosaurs: {
    difficulty: "medium",
  },
  mythical: {
    difficulty: "medium",
  },
  birds: {
    difficulty: "medium",
  },
  architecture: {
    difficulty: "medium",
  },
  sports: {
    difficulty: "easy",
  },
  memes: {
    difficulty: "easy",
  },
  adult_zen: {
    difficulty: "hard",
  },
  spicy_bold: {
    difficulty: "medium",
    subjects: [
      "skull with roses intertwined",
      "tattoo-style anchor and swallow",
      "flaming dice",
      "cobra coiled around a dagger",
      "rock guitar with lightning",
      "sugar skull with marigolds",
      "tribal dragon sleeve pattern",
      "vintage pin-up with wrench",
      "skull wearing a crown",
      "snake wrapping around a sword",
      "flaming heart with barbed wire",
      "motorbike engine close-up",
      "kraken tentacles gripping a ship",
      "geometric wolf head",
      "barbed wire rose frame",
      "neon sign saying rebel",
      "skull with crossed wrenches",
      "traditional eagle with banner",
      "phoenix rising in bold lines",
      "spiderweb with spider",
    ],
  },
  children_characters: {
    difficulty: "easy",
  },
  vintage_retro: {
    difficulty: "medium",
  },
  gaming_tech: {
    difficulty: "medium",
  },
  holidays: {
    difficulty: "medium",
  },
  music_dance: {
    difficulty: "medium",
  },
  steampunk: {
    difficulty: "hard",
  },
  tribal_ethnic: {
    difficulty: "medium",
  },
};

// title, description and keywords come from src/shared/categories.js; difficulty and
// subjects stay here.
// --- buildCategoryDefs start ---
function buildCategoryDefs() {
  return Object.fromEntries(
    contentCategories().map(category => [
      category.key,
      {
        title: category.title,
        description: category.description,
        keywords: category.keywords,
        ...CATEGORY_EXTRAS[category.key],
      },
    ])
  );
}
// --- buildCategoryDefs end ---

const CATEGORY_DEFS = buildCategoryDefs();

/**
 * Exported CATEGORIES, ordered by CATEGORY_KEYS so iteration order matches
 * the canonical category list (and stays in sync with it).
 * @type {Record<string, CategoryDef>}
 */
export const CATEGORIES = Object.fromEntries(
  CATEGORY_KEYS.map(key => [key, CATEGORY_DEFS[key]]).filter(([, def]) => def !== undefined)
);

/**
 * Build a flat tag-to-category index from all category keywords.
 * Each tag (lowercase, normalized) maps to an array of category keys that use it.
 * Built at module load from CATEGORY_DEFS so it stays in sync automatically.
 */
export const TAG_INDEX = Object.entries(CATEGORY_DEFS).reduce((acc, [catKey, def]) => {
  for (const kw of def.keywords) {
    const tag = kw.toLowerCase().trim();
    if (!acc[tag]) {
      acc[tag] = [];
    }
    if (!acc[tag].includes(catKey)) {
      acc[tag].push(catKey);
    }
  }
  return acc;
}, Object.create(null));

/**
 * Sanity check: every CATEGORY_KEY must have a definition (and vice versa).
 * Runs at module load; throws on mismatch so a partial port fails fast.
 */
for (const key of CATEGORY_KEYS) {
  if (!CATEGORIES[key]) {
    throw new Error(`CATEGORIES missing definition for CATEGORY_KEY: ${key}`);
  }
}
if (Object.keys(CATEGORIES).length !== CATEGORY_KEYS.length) {
  throw new Error(
    `CATEGORIES count (${Object.keys(CATEGORIES).length}) != CATEGORY_KEYS count (${CATEGORY_KEYS.length})`
  );
}
