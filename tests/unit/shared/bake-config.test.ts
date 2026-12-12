import { describe, it, expect } from "vitest";
import {
  GROUPS,
  SEASONAL_GROUP,
  CONFIG_VERSION,
  TEXT_CALL_NEURONS,
  planRollingDay,
  cycleDayOf,
  textGroupForDay,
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

describe("bake-config budget (rolling plan)", () => {
  it("measures 104 neurons per image and 72 per text call, 80 images a day", () => {
    expect(NEURONS_PER_IMAGE).toBe(104);
    expect(TEXT_CALL_NEURONS).toBe(72);
    expect(TEXT_CAP_NEURONS).toBe(144);
    expect(IMAGE_CALLS).toBe(80);
    expect(CONFIG_VERSION).toBe("v6");
    expect(USABLE_NEURONS).toBe(9500);
  });

  it("an 80-image day plus one text call is 8,392 neurons and fits the line", () => {
    const budget = dayBudget(planRollingDay("2027-01-01"));
    expect(budget.plannedImages).toBe(80);
    expect(budget.plannedNeurons).toBe(8392);
    expect(budget.plannedNeurons).toBeLessThanOrEqual(8500);
    expect(budget.fitsLine).toBe(true);
  });
});

describe("planRollingDay (14-day cycle)", () => {
  const FIRST = "2026-12-14"; // dayIndex 347, cycle day 5
  const dateAt = (offset: number) =>
    new Date(Date.UTC(2026, 0, 1) + (dayIndex(FIRST) + offset) * 86400000)
      .toISOString()
      .slice(0, 10);
  const pairKey = (s: any) => `${s.group}/${s.subjectId}/${s.style === "" ? "classic" : s.style}`;
  const cycle = Array.from({ length: 14 }, (_, i) => dateAt(i));

  it("never plans more than 80 slots, every day within 8,500 neurons", () => {
    for (const day of cycle) {
      const planned = planRollingDay(day);
      expect(planned.length).toBeLessThanOrEqual(80);
      expect(new Set(planned.map(pairKey)).size).toBe(planned.length);
      expect(dayBudget(planned).plannedNeurons).toBeLessThanOrEqual(8500);
    }
  });

  it("covers all 1,100 pairs (1,000 non-classic, 100 classic) in 14 days", () => {
    const seen = new Set<string>();
    const primary = new Set<string>();
    for (const day of cycle) {
      for (const slot of planRollingDay(day)) {
        seen.add(pairKey(slot));
        if (!slot.spare) primary.add(pairKey(slot));
      }
    }
    const classic = [...seen].filter(k => k.endsWith("/classic"));
    expect(classic).toHaveLength(100);
    expect(seen.size).toBe(1100);
    // Without the spares each pair is planned exactly once: 1,100 slots.
    expect(primary.size).toBe(1100);
  });

  it("is deterministic for a date", () => {
    for (const day of cycle) {
      expect(JSON.stringify(planRollingDay(day))).toBe(JSON.stringify(planRollingDay(day)));
    }
  });

  it("bakes GROUPS[cycleDay] with its 10 non-classic styles on cycle days 0 to 11", () => {
    for (let c = 0; c < 12; c += 1) {
      const day = cycle.find(d => cycleDayOf(d) === c)!;
      const planned = planRollingDay(day);
      expect(planned).toHaveLength(80);
      expect(new Set(planned.map(s => s.group))).toEqual(new Set([GROUPS[c].key]));
      expect(planned.every(s => s.style !== "")).toBe(true);
      expect(textGroupForDay(day)).toBe(GROUPS[c]);
    }
  });

  it("bakes classic for groups 0 to 9 on cycle day 12", () => {
    const day = cycle.find(d => cycleDayOf(d) === 12)!;
    const planned = planRollingDay(day);
    expect(planned).toHaveLength(80);
    expect(planned.every(s => s.style === "" && s.tier === 1)).toBe(true);
    expect(new Set(planned.map(s => s.group))).toEqual(
      new Set(GROUPS.slice(0, 10).map(g => g.key))
    );
  });

  it("bakes 16 classics, 44 seasonal and 20 spares on cycle day 13", () => {
    const day = cycle.find(d => cycleDayOf(d) === 13)!;
    const planned = planRollingDay(day);
    expect(planned).toHaveLength(80);
    expect(planned.filter(s => s.group === SEASONAL_GROUP.key)).toHaveLength(44);
    expect(planned.filter(s => s.style === "" && s.group !== SEASONAL_GROUP.key)).toHaveLength(16);
    expect(planned.filter(s => s.spare)).toHaveLength(20);
    expect(textGroupForDay(day)).toBe(SEASONAL_GROUP);
  });

  it("re-bakes the given failed pairs first in the spare slots", () => {
    const day = cycle.find(d => cycleDayOf(d) === 13)!;
    const retryPairs = [
      { group: "dinosaurs", subjectId: "trex", style: "doodle" },
      { group: "space_tech", subjectId: "rocket", style: "" },
    ];
    const spares = planRollingDay(day, { retryPairs }).filter(s => s.spare);
    expect(spares).toHaveLength(20);
    expect(spares.slice(0, 2).map(pairKey)).toEqual([
      "dinosaurs/trex/doodle",
      "space_tech/rocket/classic",
    ]);
  });

  it("returns the same pairs for the same cycle day 14 days apart, apart from spares", () => {
    const a = planRollingDay(dateAt(0))
      .filter(s => !s.spare)
      .map(pairKey);
    const b = planRollingDay(dateAt(14))
      .filter(s => !s.spare)
      .map(pairKey);
    expect(b).toEqual(a);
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
    expect(filesForDay(IMAGE_CALLS)).toBe(82);
    expect(monthFiles).toBe(2542);
    expect(monthFiles).toBeLessThanOrEqual(20000);
  });
});

describe("hash helpers", () => {
  it("fnv1a matches the FNV-1a reference for the empty string and a known word", () => {
    expect(fnv1a("")).toBe(0x811c9dc5);
    expect(fnv1a("a")).toBe(0xe40c292c);
  });
});
