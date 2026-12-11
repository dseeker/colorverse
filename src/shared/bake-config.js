/**
 * Daily bake configuration and planner (prebake-plan-v4).
 *
 * Pure functions only: no I/O, no clock, no randomness. The same day index and
 * config version always produce a byte-identical plan, so the archive can be
 * rebuilt from (day, CONFIG_VERSION) alone.
 *
 * Budget: 10,000 free Workers AI neurons/day, 5% reserve kept back, text capped,
 * remaining neurons spent on flux-2-klein-4b images at 512x512.
 */

export const CONFIG_VERSION = "v5";

export const POOL_NEURONS_PER_DAY = 10000;
export const RESERVE_FRACTION = 0.05;
export const USABLE_NEURONS = Math.floor(POOL_NEURONS_PER_DAY * (1 - RESERVE_FRACTION)); // 9500
export const TEXT_CAP_NEURONS = 400;
export const NEURONS_PER_IMAGE = 26.05;
export const IMAGE_SIZE = 512;
export const IMAGE_CALLS = Math.floor((USABLE_NEURONS - TEXT_CAP_NEURONS) / NEURONS_PER_IMAGE); // 349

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
 * Plan one day: 349 image slots over the 13 groups, tier-ordered for the bake.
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
 * Budget check for a planned day: how many image calls, and the neuron total.
 */
// --- dayBudget start ---
export function dayBudget(planned) {
  const plannedImages = planned.length;
  const plannedNeurons =
    Math.round((plannedImages * NEURONS_PER_IMAGE + TEXT_CAP_NEURONS) * 100) / 100;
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
 * Files written to the archive for one day (images + catalog + manifest).
 */
// --- filesForDay start ---
export function filesForDay(imageCount = IMAGE_CALLS) {
  return imageCount + FILES_PER_DAY_EXTRA;
}
// --- filesForDay end ---
