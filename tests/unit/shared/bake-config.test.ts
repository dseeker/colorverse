import { describe, it, expect } from "vitest";
import {
  GROUPS,
  SEASONAL_GROUP,
  IMAGE_CALLS,
  USABLE_NEURONS,
  TEXT_CAP_NEURONS,
  NEURONS_PER_IMAGE,
  allStyleKeysFor,
  planDay,
  dayBudget,
  dayIndex,
  filesForDay,
  fnv1a,
} from "../../../src/shared/bake-config.js";

const ALL_GROUPS = [...GROUPS, SEASONAL_GROUP];
const LINE_STYLES = [
  "bold-simple",
  "minimalist",
  "doodle",
  "mosaic",
  "intricate",
  "zentangle",
  "kawaii",
  "whimsical",
  "organic",
  "geometric",
  "vintage",
  "fantasy",
  "futuristic",
  "architectural",
];

describe("bake-config budget (V9, V10)", () => {
  it("5% reserve gives 349 image calls and fits the usable line", () => {
    expect(USABLE_NEURONS).toBe(9500);
    expect(IMAGE_CALLS).toBe(349);
    expect(TEXT_CAP_NEURONS + IMAGE_CALLS * NEURONS_PER_IMAGE).toBeLessThanOrEqual(USABLE_NEURONS);
  });

  it("a planned day spends 9,491.45 neurons and fits the line", () => {
    const planned = planDay("2027-01-01");
    const budget = dayBudget(planned);
    expect(budget.plannedImages).toBe(349);
    expect(budget.plannedNeurons).toBe(9491.45);
    expect(budget.fitsLine).toBe(true);
  });
});

describe("planDay structure (V9)", () => {
  const planned = planDay("2027-01-01");

  it("produces exactly 349 slots across 13 groups", () => {
    expect(planned).toHaveLength(349);
    expect(new Set(planned.map(s => s.group)).size).toBe(13);
  });

  it("has tier counts 100 / 100 / 100 / 49", () => {
    const counts = [1, 2, 3, 4].map(t => planned.filter(s => s.tier === t).length);
    expect(counts).toEqual([100, 100, 100, 49]);
  });

  it("gives every subject classic plus 2 or 3 extras (3 or 4 styles total)", () => {
    for (const group of ALL_GROUPS) {
      for (const subject of group.subjects) {
        const mine = planned.filter(s => s.subjectId === subject.id && s.group === group.key);
        const classic = mine.filter(s => s.style === "");
        const extras = mine.filter(s => s.style !== "");
        expect(classic).toHaveLength(1);
        expect(extras.length === 2 || extras.length === 3).toBe(true);
        expect(new Set(mine.map(s => s.style)).size).toBe(mine.length);
      }
    }
  });

  it("uses each eligible style exactly twice per category, once per seasonal day", () => {
    for (const group of GROUPS) {
      const styles = allStyleKeysFor(group).filter(k => k !== "");
      for (const style of styles) {
        const count = planned.filter(s => s.group === group.key && s.style === style).length;
        expect(count).toBe(2);
      }
    }
    const seasonalStyles = allStyleKeysFor(SEASONAL_GROUP).filter(k => k !== "");
    for (const style of seasonalStyles) {
      const count = planned.filter(s => s.group === SEASONAL_GROUP.key && s.style === style).length;
      expect(count).toBeLessThanOrEqual(1);
    }
  });

  it("shows every baked line style every day, at least 6 times", () => {
    const counts = Object.fromEntries(LINE_STYLES.map(k => [k, 0]));
    for (const slot of planned) {
      if (slot.style !== "") counts[slot.style] += 1;
    }
    for (const style of LINE_STYLES) {
      expect(counts[style]).toBeGreaterThanOrEqual(6);
    }
  });

  it("never bakes children_friendly (alias of bold-simple) or painted_preview", () => {
    const keys = new Set(planned.map(s => s.style));
    expect(keys.has("children_friendly")).toBe(false);
    expect(keys.has("painted_preview")).toBe(false);
  });
});

describe("planDay determinism and coverage (V9)", () => {
  it("same day gives byte-identical plan", () => {
    expect(JSON.stringify(planDay("2027-03-14"))).toBe(JSON.stringify(planDay("2027-03-14")));
  });

  it("golden: 2027-01-01 first five tier-1 slots", () => {
    const first = planDay("2027-01-01")
      .filter(s => s.tier === 1)
      .slice(0, 5);
    expect(first.map(s => s.subjectId)).toMatchSnapshot();
  });

  it("over 3,650 simulated days every subject sees all of its eligible styles within 60 days", () => {
    const DAYS = 3650;
    const WINDOW = 60;
    const base = dayIndex("2027-01-01");
    const dateFor = (offset: number) => {
      const ms = Date.UTC(2026, 0, 1) + (base + offset) * 86400000;
      return new Date(ms).toISOString().slice(0, 10);
    };

    const perDay: Map<string, Set<string>>[] = [];
    for (let day = 0; day < DAYS; day += 1) {
      const bySubject = new Map<string, Set<string>>();
      for (const slot of planDay(dateFor(day))) {
        const key = `${slot.group}|${slot.subjectId}`;
        if (!bySubject.has(key)) bySubject.set(key, new Set());
        if (slot.style !== "") bySubject.get(key)!.add(slot.style);
      }
      perDay.push(bySubject);
    }

    for (const group of ALL_GROUPS) {
      const eligible = allStyleKeysFor(group).filter(k => k !== "");
      for (const subject of group.subjects) {
        const key = `${group.key}|${subject.id}`;
        for (let start = 0; start + WINDOW <= DAYS; start += 1) {
          const seen = new Set<string>();
          for (let j = start; j < start + WINDOW; j += 1) {
            for (const style of perDay[j].get(key) ?? []) seen.add(style);
          }
          if (seen.size < eligible.length) {
            throw new Error(`${key} missing styles in window starting day ${start}`);
          }
        }
      }
    }
  }, 120000);
});

describe("subject ids are stable (prompt rewrites must not touch them)", () => {
  it("keeps every group key and subject id in order", () => {
    const ids = Object.fromEntries(ALL_GROUPS.map(g => [g.key, g.subjects.map(s => s.id)]));
    expect(ids).toEqual({
      animals_pets: ["cat", "dog", "rabbit", "owl", "horse", "fish", "turtle", "elephant"],
      fantasy_unicorns: [
        "unicorn",
        "dragon",
        "fairy",
        "castle",
        "mermaid",
        "wizard",
        "phoenix",
        "knight",
      ],
      dinosaurs: [
        "trex",
        "triceratops",
        "stegosaurus",
        "brachiosaurus",
        "pterodactyl",
        "baby-dino",
        "ankylosaurus",
        "dino-volcano",
      ],
      mandalas_patterns: [
        "lotus-mandala",
        "sun-mandala",
        "tribal-pattern",
        "paisley",
        "star-mandala",
        "zen-garden",
        "kaleidoscope",
        "round-ornament",
      ],
      nature_flowers: [
        "rose",
        "sunflower",
        "oak-tree",
        "mushrooms",
        "tulips",
        "waterfall",
        "autumn-leaves",
        "water-lily",
      ],
      vehicles_machines: [
        "race-car",
        "fire-truck",
        "steam-train",
        "airplane",
        "bicycle",
        "tractor",
        "sailboat",
        "hot-air-balloon",
      ],
      space_tech: [
        "rocket",
        "ringed-planet",
        "astronaut",
        "flying-saucer",
        "satellite",
        "friendly-robot",
        "crescent-moon",
        "game-controller",
      ],
      food_treats: [
        "cupcake",
        "ice-cream",
        "pizza",
        "fruit-basket",
        "donut",
        "pancakes",
        "lemonade",
        "cookies",
      ],
      places_architecture: [
        "city-skyline",
        "stone-bridge",
        "lighthouse",
        "windmill",
        "ancient-temple",
        "cottage",
        "street-lanterns",
        "pagoda",
      ],
      sports_music: [
        "soccer-ball",
        "basketball",
        "guitar",
        "drum-kit",
        "skateboard",
        "swimmer",
        "grand-piano",
        "tennis",
      ],
      kids_preschool: [
        "letter-a",
        "numbers-123",
        "basic-shapes",
        "teddy-bear",
        "balloons",
        "smiling-sun",
        "toy-blocks",
        "cartoon-bear",
      ],
      holidays_seasons: [
        "jack-o-lantern",
        "christmas-tree",
        "snowman",
        "birthday-cake",
        "easter-eggs",
        "spring-butterflies",
        "harvest-turkey",
        "fireworks",
      ],
      seasonal: ["spring-daisies", "summer-beach", "autumn-harvest", "winter-snowflake"],
    });
  });
});

describe("archive file ceiling (V11)", () => {
  it("a 31-day month stays under the Pages 20,000 file limit", () => {
    const monthFiles = 31 * filesForDay(IMAGE_CALLS);
    expect(filesForDay(IMAGE_CALLS)).toBe(351);
    expect(monthFiles).toBe(10881);
    expect(monthFiles).toBeLessThanOrEqual(20000);
  });
});

describe("hash helpers", () => {
  it("fnv1a matches the FNV-1a reference for the empty string and a known word", () => {
    expect(fnv1a("")).toBe(0x811c9dc5);
    expect(fnv1a("a")).toBe(0xe40c292c);
  });
});
