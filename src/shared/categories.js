/**
 * The one definition of a site category (DATA-PLAN decision 2): key, title,
 * description, keywords, archive group (or null) and order. src/app.js, the
 * content worker constants and src/services/dailySet.js all read this list.
 *
 * group: the bake group key (src/shared/bake-config.js) whose subjects fill the
 * category in archive mode, or null for a category the archive does not cover.
 * pseudo: not a content category with its own page list (the seasonal gallery);
 * it only maps the seasonal bake group.
 * instructions: extra guidance appended to the LLM prompt that fills the category.
 */
export const CATEGORIES = [
  {
    key: "animals",
    title: "Animal Kingdom",
    description: "Discover the wonderful world of animals from cute pets to wild creatures.",
    keywords: ["animals", "wildlife", "pets", "zoo", "creatures"],
    group: "animals_pets",
    order: 1,
    instructions:
      "Include domestic pets, wild animals, farm animals, zoo animals, and marine life.",
  },
  {
    key: "fantasy",
    title: "Fantasy & Magic",
    description: "Enter magical realms filled with dragons, unicorns, and mystical adventures.",
    keywords: ["fantasy", "magic", "dragons", "unicorns", "mystical"],
    group: "fantasy_unicorns",
    order: 2,
    instructions:
      "Include dragons, unicorns, fairies, wizards, magical castles, and mythical creatures.",
  },
  {
    key: "mandalas",
    title: "Mandala Meditation",
    description: "Find peace and focus with intricate mandala patterns for mindful coloring.",
    keywords: ["mandalas", "meditation", "patterns", "zen", "mindfulness"],
    group: "mandalas_patterns",
    order: 3,
    instructions:
      "Include geometric mandalas, floral mandalas, sacred geometry, and meditation patterns.",
  },
  {
    key: "vehicles",
    title: "Vehicles & Transportation",
    description: "Explore cars, trucks, planes, and all kinds of amazing vehicles.",
    keywords: ["vehicles", "cars", "trucks", "planes", "transportation"],
    group: "vehicles_machines",
    order: 4,
    instructions:
      "Include cars, trucks, airplanes, boats, trains, motorcycles, and emergency vehicles.",
  },
  {
    key: "nature",
    title: "Nature & Landscapes",
    description: "Beautiful scenes from nature including forests, mountains, and gardens.",
    keywords: ["nature", "landscapes", "trees", "flowers", "outdoors"],
    group: "nature_flowers",
    order: 5,
    instructions: "Include forests, mountains, beaches, gardens, trees, and natural landscapes.",
  },
  {
    key: "food",
    title: "Delicious Food & Treats",
    description: "Tasty treats, healthy foods, and culinary delights to color.",
    keywords: ["food", "treats", "cooking", "desserts", "cuisine"],
    group: "food_treats",
    order: 6,
    instructions:
      "Include fruits, vegetables, desserts, cooking scenes, and international cuisine.",
  },
  {
    key: "space",
    title: "Space & Astronomy",
    description: "Blast off to explore planets, stars, and cosmic adventures.",
    keywords: ["space", "planets", "stars", "astronomy", "rockets"],
    group: "space_tech",
    order: 7,
    instructions: "Include planets, rockets, astronauts, space stations, and cosmic scenes.",
  },
  {
    key: "abstract",
    title: "Abstract Art",
    description: "Creative abstract designs and artistic patterns for imagination.",
    keywords: ["abstract", "art", "patterns", "creative", "artistic"],
    group: "mandalas_patterns",
    order: 8,
    instructions:
      "Include geometric patterns, abstract shapes, artistic designs, and creative compositions.",
  },
  {
    key: "flowers",
    title: "Beautiful Flowers",
    description: "Gorgeous floral designs from simple blooms to elaborate bouquets.",
    keywords: ["flowers", "floral", "gardens", "blooms", "botanical"],
    group: "nature_flowers",
    order: 9,
    instructions: "Include roses, sunflowers, daisies, bouquets, and botanical illustrations.",
  },
  {
    key: "ocean",
    title: "Ocean & Sea Life",
    description: "Dive into underwater worlds filled with sea creatures and coral reefs.",
    keywords: ["ocean", "sea", "marine", "underwater", "aquatic"],
    group: "animals_pets",
    order: 10,
    instructions: "Include fish, dolphins, coral reefs, underwater scenes, and marine life.",
  },
  {
    key: "dinosaurs",
    title: "Prehistoric Dinosaurs",
    description: "Travel back in time to the age of mighty dinosaurs and ancient creatures.",
    keywords: ["dinosaurs", "prehistoric", "fossils", "ancient", "paleontology"],
    group: "dinosaurs",
    order: 11,
    instructions:
      "Include T-Rex, Triceratops, Stegosaurus, and various dinosaur species in prehistoric settings.",
  },
  {
    key: "mythical",
    title: "Mythical Creatures",
    description: "Legendary beings from folklore and mythology around the world.",
    keywords: ["mythical", "legends", "folklore", "creatures", "mythology"],
    group: "fantasy_unicorns",
    order: 12,
    instructions: "Include griffins, phoenixes, centaurs, and creatures from various mythologies.",
  },
  {
    key: "birds",
    title: "Birds & Flight",
    description: "Soar with beautiful birds from tiny hummingbirds to majestic eagles.",
    keywords: ["birds", "flight", "wings", "feathers", "avian"],
    group: "animals_pets",
    order: 13,
    instructions: "Include eagles, hummingbirds, owls, peacocks, and birds in flight.",
  },
  {
    key: "architecture",
    title: "Buildings & Architecture",
    description: "Explore amazing buildings, castles, and architectural wonders.",
    keywords: ["architecture", "buildings", "castles", "monuments", "structures"],
    group: "places_architecture",
    order: 14,
    instructions: "Include castles, cathedrals, modern buildings, and architectural landmarks.",
  },
  {
    key: "sports",
    title: "Sports & Recreation",
    description: "Active sports, games, and recreational activities for all ages.",
    keywords: ["sports", "games", "recreation", "athletics", "competition"],
    group: "sports_music",
    order: 15,
    instructions: "Include soccer, basketball, swimming, and various recreational activities.",
  },
  {
    key: "memes",
    title: "Internet Memes & Pop Culture",
    description: "Fun and trendy internet memes, viral content, and pop culture references.",
    keywords: ["memes", "internet", "viral", "trending", "pop culture"],
    group: null,
    order: 16,
    instructions:
      "Include popular meme formats, viral animals, and internet culture references suitable for coloring.",
  },
  {
    key: "adult_zen",
    title: "Adult Zen & Sophistication",
    description: "Complex, sophisticated designs for adult colorists seeking detailed meditation.",
    keywords: ["adult", "sophisticated", "complex", "detailed", "zen"],
    group: "mandalas_patterns",
    order: 17,
    instructions: "Include intricate patterns, wine themes, coffee art, and sophisticated motifs.",
  },
  {
    key: "spicy_bold",
    title: "Bold & Spicy Designs",
    description: "Edgy, bold patterns with attitude - skulls, tattoo-style, and rock themes.",
    keywords: ["bold", "edgy", "skulls", "tattoo", "rock"],
    group: null,
    order: 18,
    instructions: "Include skull art, tattoo designs, rock band themes, and edgy patterns.",
  },
  {
    key: "children_characters",
    title: "Cute Children's Characters",
    description:
      "Beloved children's characters and friendly cartoon companions for young colorists.",
    keywords: ["children", "characters", "cartoon", "friendly", "kids"],
    group: "kids_preschool",
    order: 19,
    instructions:
      "Include popular children's cartoon characters, fairy tale characters, and kid-friendly mascots.",
  },
  {
    key: "vintage_retro",
    title: "Vintage & Retro Vibes",
    description: "Nostalgic designs from past decades with classic style and charm.",
    keywords: ["vintage", "retro", "classic", "nostalgic", "antique"],
    group: "places_architecture",
    order: 20,
    instructions: "Include 1950s diner themes, vintage cars, retro patterns, and classic designs.",
  },
  {
    key: "gaming_tech",
    title: "Gaming & Technology",
    description: "Video game characters, retro gaming, robots, and futuristic technology.",
    keywords: ["gaming", "technology", "robots", "futuristic", "digital"],
    group: "space_tech",
    order: 21,
    instructions: "Include game controllers, pixel art, robots, and sci-fi technology.",
  },
  {
    key: "holidays",
    title: "Holidays & Celebrations",
    description: "Festive designs for all holidays and special celebrations year-round.",
    keywords: ["holidays", "celebrations", "festive", "seasonal", "traditions"],
    group: "holidays_seasons",
    order: 22,
    instructions: "Include Christmas, Halloween, Easter, birthdays, and cultural holidays.",
  },
  {
    key: "music_dance",
    title: "Music & Dance",
    description: "Musical instruments, dance poses, and rhythm-inspired artistic designs.",
    keywords: ["music", "dance", "instruments", "rhythm", "performance"],
    group: "sports_music",
    order: 23,
    instructions: "Include guitars, pianos, dancers, music notes, and concert scenes.",
  },
  {
    key: "steampunk",
    title: "Steampunk & Victorian",
    description: "Intricate steampunk machinery, Victorian elegance, and clockwork mechanisms.",
    keywords: ["steampunk", "victorian", "gears", "clockwork", "mechanical"],
    group: "vehicles_machines",
    order: 24,
    instructions: "Include gears, steam machines, Victorian ladies, and clockwork animals.",
  },
  {
    key: "tribal_ethnic",
    title: "Tribal & Cultural Patterns",
    description: "Beautiful traditional patterns and designs from cultures around the world.",
    keywords: ["tribal", "cultural", "traditional", "ethnic", "patterns"],
    group: "mandalas_patterns",
    order: 25,
    instructions: "Include tribal masks, cultural symbols, traditional patterns, and ethnic art.",
  },
  {
    key: "seasonal",
    title: "Seasonal Gallery",
    description: "Seasonal coloring pages that follow the time of year.",
    keywords: ["seasonal"],
    group: "seasonal",
    order: 26,
    instructions: "",
    pseudo: true,
  },
];

// --- contentCategories start ---
// The categories that have their own page list (everything except the seasonal pseudo-category).
export function contentCategories() {
  return CATEGORIES.filter(category => !category.pseudo);
}
// --- contentCategories end ---

// --- categoryByKey start ---
export function categoryByKey(key) {
  return CATEGORIES.find(category => category.key === key) ?? null;
}
// --- categoryByKey end ---
