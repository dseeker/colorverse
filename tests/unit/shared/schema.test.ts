import { describe, it, expect } from "vitest";
import { SCHEMA_VERSION, validateCatalog, validateManifest } from "../../../src/shared/schema.js";

const slot = {
  key: "animals_pets/cat__classic",
  group: "animals_pets",
  subjectId: "cat",
  style: "classic",
  status: "ok",
  file: "animals_pets/cat__classic.webp",
};
const manifest = () => ({ schemaVersion: 1, date: "2026-12-09", slots: [{ ...slot }] });
const catalog = () => ({
  schemaVersion: 1,
  groups: {
    animals_pets: {
      cat: { title: "Sleepy Cat", description: "A cat.", keywords: ["cat"], source: "model" },
    },
  },
});

describe("validateManifest", () => {
  it("accepts a valid manifest and every status", () => {
    expect(SCHEMA_VERSION).toBe(1);
    expect(validateManifest(manifest())).toEqual({ ok: true, errors: [] });
    const m = manifest();
    m.slots = [
      { ...slot, status: "absent", file: null },
      { ...slot, status: "pending", file: null },
    ];
    expect(validateManifest(m).ok).toBe(true);
  });

  it("rejects a missing or unknown schemaVersion", () => {
    const { schemaVersion: _v, ...none } = manifest();
    expect(validateManifest(none).ok).toBe(false);
    expect(validateManifest({ ...manifest(), schemaVersion: 2 }).ok).toBe(false);
    expect(validateManifest(null).ok).toBe(false);
  });

  it("rejects a missing field, a bad status and a bad date", () => {
    const m = manifest();
    delete (m.slots[0] as any).subjectId;
    expect(validateManifest(m).errors[0]).toContain("subjectId");
    expect(validateManifest({ ...manifest(), slots: [{ ...slot, status: "done" }] }).ok).toBe(
      false
    );
    expect(validateManifest({ ...manifest(), slots: [{ ...slot, file: 3 }] }).ok).toBe(false);
    expect(validateManifest({ ...manifest(), date: "12/09/2026" }).ok).toBe(false);
    expect(validateManifest({ ...manifest(), date: undefined }).ok).toBe(false);
    expect(validateManifest({ ...manifest(), slots: "x" }).ok).toBe(false);
  });
});

describe("validateCatalog", () => {
  it("accepts a valid catalog, with or without keywords and source", () => {
    expect(validateCatalog(catalog())).toEqual({ ok: true, errors: [] });
    expect(
      validateCatalog({ schemaVersion: 1, groups: { g: { s: { title: "Ab", description: "" } } } })
        .ok
    ).toBe(true);
    expect(validateCatalog({ schemaVersion: 1, groups: {} }).ok).toBe(true);
  });

  it("rejects a wrong or missing version", () => {
    expect(validateCatalog({ ...catalog(), schemaVersion: 0 }).ok).toBe(false);
    const { schemaVersion: _v, ...none } = catalog();
    expect(validateCatalog(none).ok).toBe(false);
  });

  it("rejects missing or malformed entry fields", () => {
    const bad = (entry: unknown) =>
      validateCatalog({ schemaVersion: 1, groups: { g: { s: entry } } });
    expect(bad({ description: "x" }).ok).toBe(false);
    expect(bad({ title: "A", description: "x" }).ok).toBe(false);
    expect(bad({ title: "x".repeat(61), description: "x" }).ok).toBe(false);
    expect(bad({ title: "Okay" }).ok).toBe(false);
    expect(bad({ title: "Okay", description: "x", keywords: "a" }).ok).toBe(false);
    expect(bad({ title: "Okay", description: "x", keywords: [1] }).ok).toBe(false);
    expect(bad({ title: "Okay", description: "x", source: "llm" }).ok).toBe(false);
    expect(validateCatalog({ schemaVersion: 1 }).ok).toBe(false);
  });
});
