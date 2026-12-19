/**
 * Daily bake configuration and planner (prebake-plan-v4, rolling catalogue plan).
 *
 * Pure functions only: no I/O, no clock, no randomness. The same day index and
 * config version always produce a byte-identical plan, so the archive can be
 * rebuilt from (day, CONFIG_VERSION) alone.
 *
 * Budget: 10,000 free Workers AI neurons/day, 5% reserve kept back. Measured cost
 * is about 104 neurons per flux-2-klein-4b image (a single 1024x1024 call measured
 * 104 too) and about 72 per text call, so a day bakes 80 images from a fixed 14-day
 * rolling schedule (planRollingDay) and makes one text call (two at most).
 */

export const CONFIG_VERSION = "v6";

export const POOL_NEURONS_PER_DAY = 10000;
export const RESERVE_FRACTION = 0.05;
export const USABLE_NEURONS = Math.floor(POOL_NEURONS_PER_DAY * (1 - RESERVE_FRACTION)); // 9500
export const TEXT_CALL_NEURONS = 72;
export const TEXT_MAX_CALLS_PER_DAY = 2;
export const TEXT_CAP_NEURONS = TEXT_CALL_NEURONS * TEXT_MAX_CALLS_PER_DAY; // 144
export const NEURONS_PER_IMAGE = 104;
// Size the archive is resized to (scripts/bake-pull.js); generation runs at GENERATE_SIZE.
export const IMAGE_SIZE = 512;
export const GENERATE_SIZE = 1024;
// Listing thumbnail size (scripts/bake-pull.js writes it next to the full image).
export const THUMB_SIZE = 512;
// Image slots per day of the rolling schedule (80 x 104 + 72 = 8,392 neurons).
export const ROLLING_CYCLE_DAYS = 14;
export const IMAGE_CALLS = 80;
export const ROLLING_DAY_SLOTS = IMAGE_CALLS;

export const FILES_PER_DAY_EXTRA = 2; // catalog.json + manifest.json

/**
 * Line styles that can be baked. Keys match src/shared/prompts.js COLORING_STYLES.
 * "" is classic. children_friendly is an alias of bold-simple and is never baked.
 */
export const UNIVERSAL_STYLES = [
  "bold-simple",
  "minimalist",
  "doodle",
  "mosaic",
  "intricate",
  "zentangle",
];

/**
 * The 12 site categories plus the seasonal group. Each group has 8 subjects
 * (seasonal: 4). Subject ids are stable forever: image prompts are built from
 * `prompt`, never from LLM text, so the archive stays reproducible.
 *
 * Optional subject fields read by imagePromptFor (src/shared/bake-core.js):
 * - `kind`: a key of SUBJECT_KIND_RULES ("figure", "mandala", "sand-garden").
 *   Ids containing "mandala" get the mandala rule without it.
 * - `detail`: free-text guidance appended after the kind rule.
 */
// --- GROUPS start ---
export const GROUPS = [
  {
    key: "animals_pets",
    title: "Animals & Pets",
    extraStyles: ["kawaii", "whimsical", "organic", "geometric"],
    subjects: [
      { id: "cat", prompt: "a cat sitting with a curled tail" },
      { id: "dog", prompt: "a happy dog with floppy ears" },
      { id: "rabbit", prompt: "a bunny with long ears" },
      { id: "owl", prompt: "a wise owl on a branch" },
      { id: "horse", prompt: "a horse with a flowing mane" },
      { id: "fish", prompt: "a tropical fish with flowing fins" },
      { id: "turtle", prompt: "a turtle with a patterned shell" },
      { id: "elephant", prompt: "a friendly elephant with a raised trunk" },
    ],
  },
  {
    key: "fantasy_unicorns",
    title: "Fantasy & Unicorns",
    extraStyles: ["fantasy", "whimsical", "kawaii", "vintage"],
    subjects: [
      { id: "unicorn", prompt: "a unicorn with a spiraling horn and flowing mane" },
      { id: "dragon", prompt: "a friendly dragon curled around a castle tower" },
      { id: "fairy", prompt: "a fairy with delicate wings on a flower", kind: "figure" },
      { id: "castle", prompt: "a fairytale castle on a hill" },
      {
        id: "mermaid",
        prompt: "a mermaid with a smiling face and long flowing hair sitting on a rock",
        kind: "figure",
      },
      {
        id: "wizard",
        prompt: "a wizard in a pointed hat and long robe holding a magic staff",
        kind: "figure",
      },
      { id: "phoenix", prompt: "a phoenix rising with spread wings" },
      { id: "knight", prompt: "a brave knight on horseback", kind: "figure" },
    ],
  },
  {
    key: "dinosaurs",
    title: "Dinosaurs",
    extraStyles: ["kawaii", "organic", "fantasy", "vintage"],
    subjects: [
      { id: "trex", prompt: "a T-rex standing tall" },
      { id: "triceratops", prompt: "a triceratops with three horns and a neck frill" },
      { id: "stegosaurus", prompt: "a stegosaurus with back plates" },
      { id: "brachiosaurus", prompt: "a long-necked brachiosaurus eating leaves" },
      { id: "pterodactyl", prompt: "a pterodactyl flying over mountains" },
      { id: "baby-dino", prompt: "a baby dinosaur hatching from an egg" },
      { id: "ankylosaurus", prompt: "an ankylosaurus with a club tail" },
      { id: "dino-volcano", prompt: "dinosaurs near an erupting volcano" },
    ],
  },
  {
    key: "mandalas_patterns",
    title: "Mandalas & Patterns",
    extraStyles: ["geometric", "organic", "vintage", "fantasy"],
    subjects: [
      { id: "lotus-mandala", prompt: "a lotus flower mandala" },
      {
        id: "sun-mandala",
        prompt: "a sun mandala, a sun disc at the center ringed by pointed rays and petals",
      },
      { id: "tribal-pattern", prompt: "a tribal pattern with bold shapes" },
      { id: "paisley", prompt: "paisley shapes arranged in a circle" },
      { id: "star-mandala", prompt: "a star-shaped mandala" },
      {
        id: "zen-garden",
        prompt:
          "a Japanese zen rock garden, three large stones circled by rippled lines in raked sand",
        kind: "sand-garden",
      },
      { id: "kaleidoscope", prompt: "a kaleidoscope pattern of diamonds" },
      { id: "round-ornament", prompt: "a decorative round ornament with swirls" },
    ],
  },
  {
    key: "nature_flowers",
    title: "Nature & Flowers",
    extraStyles: ["organic", "vintage", "whimsical", "geometric"],
    subjects: [
      { id: "rose", prompt: "a rose in full bloom" },
      { id: "sunflower", prompt: "a tall sunflower with seeds" },
      { id: "oak-tree", prompt: "a large oak tree with spreading branches" },
      { id: "mushrooms", prompt: "a cluster of mushrooms in a forest" },
      { id: "tulips", prompt: "a bunch of tulips" },
      { id: "waterfall", prompt: "a waterfall in a rocky valley" },
      { id: "autumn-leaves", prompt: "a branch with autumn leaves" },
      { id: "water-lily", prompt: "a water lily on a pond" },
    ],
  },
  {
    key: "vehicles_machines",
    title: "Vehicles & Machines",
    extraStyles: ["architectural", "futuristic", "vintage", "geometric"],
    subjects: [
      { id: "race-car", prompt: "a racing car with stripes" },
      { id: "fire-truck", prompt: "a fire truck with a ladder" },
      { id: "steam-train", prompt: "a steam train on tracks" },
      { id: "airplane", prompt: "a small airplane flying over clouds" },
      { id: "bicycle", prompt: "a bicycle with a basket" },
      { id: "tractor", prompt: "a farm tractor in a field" },
      { id: "sailboat", prompt: "a sailboat on the water" },
      { id: "hot-air-balloon", prompt: "a hot air balloon floating in the sky" },
    ],
  },
  {
    key: "space_tech",
    title: "Space & Tech",
    extraStyles: ["futuristic", "geometric", "architectural", "kawaii"],
    subjects: [
      { id: "rocket", prompt: "a rocket launching into space" },
      { id: "ringed-planet", prompt: "a ringed planet like Saturn" },
      { id: "astronaut", prompt: "an astronaut floating in space" },
      { id: "flying-saucer", prompt: "a flying saucer over a hill" },
      { id: "satellite", prompt: "a satellite orbiting the Earth" },
      { id: "friendly-robot", prompt: "a friendly robot with antennas" },
      { id: "crescent-moon", prompt: "a crescent moon with stars" },
      { id: "game-controller", prompt: "a video game controller" },
    ],
  },
  {
    key: "food_treats",
    title: "Food & Treats",
    extraStyles: ["kawaii", "whimsical", "vintage", "organic"],
    subjects: [
      { id: "cupcake", prompt: "a cupcake with a cherry on top" },
      { id: "ice-cream", prompt: "an ice cream cone with sprinkles" },
      { id: "pizza", prompt: "a slice of pizza" },
      { id: "fruit-basket", prompt: "a basket of fresh fruit" },
      { id: "donut", prompt: "a donut with sprinkles" },
      { id: "pancakes", prompt: "a stack of pancakes with berries" },
      { id: "lemonade", prompt: "a glass of lemonade with a straw" },
      { id: "cookies", prompt: "a plate of chocolate chip cookies" },
    ],
  },
  {
    key: "places_architecture",
    title: "Places & Architecture",
    extraStyles: ["architectural", "vintage", "geometric", "fantasy"],
    subjects: [
      { id: "city-skyline", prompt: "a city skyline with tall buildings" },
      { id: "stone-bridge", prompt: "a stone bridge over a river" },
      { id: "lighthouse", prompt: "a lighthouse on a cliff" },
      { id: "windmill", prompt: "a windmill on a grassy hill" },
      { id: "ancient-temple", prompt: "an ancient temple with columns" },
      { id: "cottage", prompt: "a cozy cottage with a garden" },
      { id: "street-lanterns", prompt: "a street lined with old lanterns" },
      { id: "pagoda", prompt: "a pagoda with curved roofs" },
    ],
  },
  {
    key: "sports_music",
    title: "Sports & Music",
    extraStyles: ["geometric", "vintage", "kawaii", "futuristic"],
    subjects: [
      { id: "soccer-ball", prompt: "a soccer ball on a grass field" },
      { id: "basketball", prompt: "a basketball and hoop" },
      { id: "guitar", prompt: "an acoustic guitar" },
      { id: "drum-kit", prompt: "a drum kit" },
      { id: "skateboard", prompt: "a skateboarder doing a trick", kind: "figure" },
      { id: "swimmer", prompt: "a swimmer in a pool", kind: "figure" },
      { id: "grand-piano", prompt: "a grand piano with music notes" },
      { id: "tennis", prompt: "a tennis racket and ball" },
    ],
  },
  {
    key: "kids_preschool",
    title: "Kids & Preschool",
    extraStyles: ["kawaii", "whimsical", "geometric", "fantasy", "organic", "futuristic"],
    universalOverride: ["bold-simple", "minimalist", "doodle", "mosaic"],
    subjects: [
      { id: "letter-a", prompt: "the letter A with a big apple" },
      { id: "numbers-123", prompt: "the numbers 1, 2 and 3 with cute animals" },
      { id: "basic-shapes", prompt: "a circle, square and triangle with happy faces" },
      { id: "teddy-bear", prompt: "a teddy bear wearing a bow" },
      { id: "balloons", prompt: "a bunch of balloons tied together" },
      { id: "smiling-sun", prompt: "a smiling sun peeking from a cloud" },
      { id: "toy-blocks", prompt: "stacked toy building blocks" },
      { id: "cartoon-bear", prompt: "a friendly cartoon bear waving" },
    ],
  },
  {
    key: "holidays_seasons",
    title: "Holidays & Seasons",
    extraStyles: ["whimsical", "vintage", "kawaii", "organic"],
    subjects: [
      { id: "jack-o-lantern", prompt: "a jack-o-lantern pumpkin" },
      { id: "christmas-tree", prompt: "a decorated Christmas tree" },
      { id: "snowman", prompt: "a snowman wearing a scarf" },
      { id: "birthday-cake", prompt: "a birthday cake with candles" },
      { id: "easter-eggs", prompt: "decorated Easter eggs in a nest" },
      { id: "spring-butterflies", prompt: "butterflies in a spring garden" },
      { id: "harvest-turkey", prompt: "a turkey surrounded by autumn leaves" },
      { id: "fireworks", prompt: "fireworks bursting over a city" },
    ],
  },
];
// --- GROUPS end ---

export const SEASONAL_GROUP = {
  key: "seasonal",
  title: "Seasonal",
  extraStyles: ["whimsical", "vintage", "kawaii", "organic"],
  subjects: [
    { id: "spring-daisies", prompt: "a spring bouquet of daisies" },
    { id: "summer-beach", prompt: "a beach umbrella and sandcastle" },
    { id: "autumn-harvest", prompt: "an autumn harvest scene with pumpkins" },
    { id: "winter-snowflake", prompt: "a large winter snowflake pattern" },
  ],
};

/**
 * Line style prompts keep one definition in src/shared/prompts.js. The bake only
 * needs the key list; labels and prompt text are looked up there.
 */
// --- allStyleKeysFor start ---
/**
 * Eligible style keys for a group: classic is added separately. Universal styles
 * come first, then the group's own extras (kids uses its own universal override).
 */
export function allStyleKeysFor(group) {
  const universal = group.universalOverride ?? UNIVERSAL_STYLES;
  return [...universal, ...group.extraStyles];
}
// --- allStyleKeysFor end ---

/**
 * FNV-1a 32-bit hash of a UTF-8 string. Stable across runtimes (no crypto).
 */
// --- fnv1a start ---
export function fnv1a(text) {
  let hash = 0x811c9dc5;
  for (let i = 0; i < text.length; i += 1) {
    hash ^= text.charCodeAt(i);
    hash = Math.imul(hash, 0x01000193);
  }
  return hash >>> 0;
}
// --- fnv1a end ---

/**
 * Text-step variability (generation data). Each day and batch gets one voice and
 * one title pattern, picked from the day seed by textVariantFor in bake-core.js.
 */
export const TEXT_VOICES = [
  "playful",
  "calm",
  "adventurous",
  "cosy",
  "silly",
  "poetic",
  "educational",
];

export const TEXT_TITLE_PATTERNS = [
  "adjective and noun",
  "noun with a verb",
  "a short question",
  "a two-word name",
];

/**
 * Days since 2026-01-01 UTC for a YYYY-MM-DD string.
 */
// --- dayIndex start ---
export function dayIndex(dateString) {
  const [year, month, day] = dateString.split("-").map(Number);
  const ms = Date.UTC(year, month - 1, day) - Date.UTC(2026, 0, 1);
  return Math.round(ms / 86400000);
}
// --- dayIndex end ---

/**
 * Legacy plan (prebake-plan-v4, not used by the bake any more): 349 image slots over the 13 groups, tier-ordered for the bake.
 *
 * Tier 1: classic for every subject (100). Tier 2/3/4: first, second and third
 * extra style of each subject. Each subject gets classic plus 2 or 3 extras, so
 * 3 or 4 styles per subject. Within a group every style is used exactly twice
 * (or once for the seasonal group) and no subject repeats a style.
 */
// --- planDay start ---
export function planDay(dateString) {
  const d = dayIndex(dateString);
  const groups = [...GROUPS, SEASONAL_GROUP];
  const slots = [];

  for (const group of groups) {
    // --- orderKey start ---
    const orderKey = id => fnv1a(`order|${d}|${id}`);
    // --- orderKey end ---
    // --- plusKey start ---
    const plusKey = id => fnv1a(`plus|${d}|${id}`);
    // --- plusKey end ---
    const ordered = [...group.subjects].sort((a, b) => orderKey(a.id) - orderKey(b.id));
    const byPlus = [...group.subjects].sort((a, b) => plusKey(a.id) - plusKey(b.id));
    const threeExtraCount = group.key === SEASONAL_GROUP.key ? 1 : 4;
    const threeExtra = new Set(byPlus.slice(0, threeExtraCount).map(s => s.id));

    const styles = allStyleKeysFor(group).filter(key => key !== "");
    const start = (d + fnv1a(group.key)) % styles.length;
    let cursor = 0;
    for (const subject of ordered) {
      const extras = threeExtra.has(subject.id) ? 3 : 2;
      slots.push({ group: group.key, subjectId: subject.id, style: "", tier: 1 });
      for (let t = 0; t < extras; t += 1) {
        const style = styles[(start + cursor) % styles.length];
        cursor += 1;
        slots.push({ group: group.key, subjectId: subject.id, style, tier: t + 2 });
      }
    }
  }

  return slots.map((slot, seq) => ({ ...slot, seq }));
}
// --- planDay end ---

/**
 * Budget check for a planned day: how many image calls, and the neuron total
 * (one text call plus the images).
 */
// --- dayBudget start ---
export function dayBudget(planned) {
  const plannedImages = planned.length;
  const plannedNeurons =
    Math.round((plannedImages * NEURONS_PER_IMAGE + TEXT_CALL_NEURONS) * 100) / 100;
  return {
    usable: USABLE_NEURONS,
    textCap: TEXT_CAP_NEURONS,
    imageCalls: IMAGE_CALLS,
    plannedImages,
    plannedNeurons,
    fitsLine: plannedNeurons <= USABLE_NEURONS,
  };
}
// --- dayBudget end ---

/**
 * Rolling catalogue plan: 80 slots a day on a fixed 14-day cycle (dayIndex mod 14).
 *
 *   cycle day 0..11  GROUPS[cycleDay]: 8 subjects x 10 non-classic styles (80)
 *   cycle day 12     classic for the subjects of GROUPS 0..9 (80)
 *   cycle day 13     classic for GROUPS 10 and 11 (16) + the seasonal group's 4
 *                    subjects x 11 styles, classic included (44) + 20 spare slots
 *
 * Spare slots re-bake `options.retryPairs` (failed or flagged pairs, in the order
 * given) first; any left over are the next pairs of the non-classic catalogue in
 * group order, starting where the previous cycle's spares stopped. Slots are
 * deterministic: the same date, retry list and CONFIG_VERSION give the same output.
 */
// --- cycleDayOf start ---
export function cycleDayOf(dateString) {
  const d = dayIndex(dateString);
  return ((d % ROLLING_CYCLE_DAYS) + ROLLING_CYCLE_DAYS) % ROLLING_CYCLE_DAYS;
}
// --- cycleDayOf end ---

// --- textGroupForDay start ---
/**
 * The group the day's single text call is written for: the group baked that day,
 * the seasonal group on cycle day 13, and on day 12 (classic only) the group that
 * is next in a slow rotation (one group per cycle), so text is refreshed too.
 */
export function textGroupForDay(dateString) {
  const cycleDay = cycleDayOf(dateString);
  if (cycleDay < GROUPS.length) {
    return GROUPS[cycleDay];
  }
  if (cycleDay === 13) {
    return SEASONAL_GROUP;
  }
  const cycleNumber = Math.floor(dayIndex(dateString) / ROLLING_CYCLE_DAYS);
  return GROUPS[((cycleNumber % GROUPS.length) + GROUPS.length) % GROUPS.length];
}
// --- textGroupForDay end ---

// --- nonClassicPairs start ---
function nonClassicPairs() {
  const pairs = [];
  for (const group of GROUPS) {
    for (const subject of group.subjects) {
      for (const style of allStyleKeysFor(group)) {
        pairs.push({ group: group.key, subjectId: subject.id, style });
      }
    }
  }
  return pairs;
}
// --- nonClassicPairs end ---

// --- planRollingDay start ---
export function planRollingDay(dateString, options = {}) {
  const d = dayIndex(dateString);
  const cycleDay = cycleDayOf(dateString);
  const slots = [];
  const seen = new Set();
  const add = (group, subjectId, style, tier, spare = false) => {
    const id = `${group}/${subjectId}/${style}`;
    if (seen.has(id)) {
      return false;
    }
    seen.add(id);
    slots.push(
      spare ? { group, subjectId, style, tier, spare: true } : { group, subjectId, style, tier }
    );
    return true;
  };

  if (cycleDay < GROUPS.length) {
    const group = GROUPS[cycleDay];
    for (const subject of group.subjects) {
      for (const style of allStyleKeysFor(group)) {
        add(group.key, subject.id, style, 2);
      }
    }
  } else if (cycleDay === 12) {
    for (const group of GROUPS.slice(0, 10)) {
      for (const subject of group.subjects) {
        add(group.key, subject.id, "", 1);
      }
    }
  } else {
    for (const group of GROUPS.slice(10)) {
      for (const subject of group.subjects) {
        add(group.key, subject.id, "", 1);
      }
    }
    for (const subject of SEASONAL_GROUP.subjects) {
      add(SEASONAL_GROUP.key, subject.id, "", 1);
      for (const style of allStyleKeysFor(SEASONAL_GROUP)) {
        add(SEASONAL_GROUP.key, subject.id, style, 2);
      }
    }
    const spareCount = ROLLING_DAY_SLOTS - slots.length;
    const retry = Array.isArray(options.retryPairs) ? options.retryPairs : [];
    for (const pair of retry) {
      if (slots.length >= ROLLING_DAY_SLOTS) {
        break;
      }
      add(pair.group, pair.subjectId, pair.style === "classic" ? "" : (pair.style ?? ""), 3, true);
    }
    const catalogue = nonClassicPairs();
    const cycleNumber = Math.floor(d / ROLLING_CYCLE_DAYS);
    let cursor =
      (((cycleNumber * spareCount) % catalogue.length) + catalogue.length) % catalogue.length;
    for (let tries = 0; slots.length < ROLLING_DAY_SLOTS && tries < catalogue.length; tries += 1) {
      const pair = catalogue[cursor % catalogue.length];
      cursor += 1;
      add(pair.group, pair.subjectId, pair.style, 3, true);
    }
  }

  return slots.slice(0, ROLLING_DAY_SLOTS).map((slot, seq) => ({ ...slot, seq }));
}
// --- planRollingDay end ---

/**
 * Files written to the archive for one day (images + catalog + manifest).
 */
// --- filesForDay start ---
export function filesForDay(imageCount = IMAGE_CALLS) {
  return imageCount + FILES_PER_DAY_EXTRA;
}
// --- filesForDay end ---
