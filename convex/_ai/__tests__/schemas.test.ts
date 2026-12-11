import { describe, it, expect } from "vitest";
import {
  CVDataSchema,
  ExperienceSchema,
  JobRequirementSchema,
  CoverLetterSchema,
  GenerationSchema,
} from "../schemas";
import cvClean from "./fixtures/cv-clean.json";
import cvDirty from "./fixtures/cv-dirty.json";
import cvLegacy from "./fixtures/cv-legacy-no-kpi.json";

describe("CVDataSchema", () => {
  it("parses a clean fixture", () => {
    const result = CVDataSchema.parse(cvClean);
    expect(result.personal_info.name).toBe("Jane Doe");
    expect(result.experience).toHaveLength(1);
    expect(result.skills).toHaveLength(1);
  });

  it("parses a dirty fixture via passthrough", () => {
    const result = CVDataSchema.parse(cvDirty);
    expect((result as any).unknown_field).toBe("should be preserved by passthrough");
    expect(result.experience).toHaveLength(2);
  });

  it("parses a legacy fixture without kpi/showKpi/displayMode", () => {
    const result = CVDataSchema.parse(cvLegacy);
    expect(result.experience[0].kpi).toBeUndefined();
    expect(result.experience[0].displayMode).toBeUndefined();
  });

  it("applies defaults on empty input", () => {
    const result = CVDataSchema.parse({});
    expect(result.experience).toEqual([]);
    expect(result.education).toEqual([]);
    expect(result.skills).toEqual([]);
    expect(result.languages).toEqual([]);
  });

  it("applies default email when personal_info is minimal", () => {
    const result = CVDataSchema.parse({ personal_info: { name: "X" } });
    expect(result.personal_info.email).toBe("");
  });
});

describe("ExperienceSchema", () => {
  it("allows displayMode omitted", () => {
    const result = ExperienceSchema.parse({
      company: "A", position: "B", start_date: "2020", current: false, description: [],
    });
    expect(result.displayMode).toBeUndefined();
  });

  it("rejects displayMode not in enum", () => {
    expect(() =>
      ExperienceSchema.parse({
        company: "A", position: "B", start_date: "2020", current: false, description: [],
        displayMode: "weird",
      })
    ).toThrow();
  });
});

describe("Ancillary schemas", () => {
  it("JobRequirementSchema parses a requirement, variants defaulting to none", () => {
    const result = JobRequirementSchema.parse({ label: "Figma", kind: "tool", importance: "required", quote: "Figma" });
    expect(result).toMatchObject({ label: "Figma", kind: "tool", importance: "required", quote: "Figma", variants: [] });
  });

  it("JobRequirementSchema reads null variants as none", () => {
    expect(JobRequirementSchema.parse({ label: "Figma", kind: "tool", importance: "preferred", quote: "Figma", variants: null }).variants).toEqual([]);
  });

  it("JobRequirementSchema rejects an unknown kind or importance", () => {
    expect(JobRequirementSchema.safeParse({ label: "Figma", kind: "skill", importance: "required", quote: "Figma" }).success).toBe(false);
    expect(JobRequirementSchema.safeParse({ label: "Figma", kind: "tool", importance: "must", quote: "Figma" }).success).toBe(false);
  });

  it("CoverLetterSchema parses letter fields", () => {
    const body = "B".repeat(200);
    const result = CoverLetterSchema.parse({
      subject: "s", greeting: "g", body, closing: "c",
    });
    expect(result.body).toBe(body);
  });

  it("CoverLetterSchema rejects empty subject/greeting/closing", () => {
    const body = "B".repeat(200);
    expect(() => CoverLetterSchema.parse({ subject: "", greeting: "g", body, closing: "c" })).toThrow();
    expect(() => CoverLetterSchema.parse({ subject: "s", greeting: "", body, closing: "c" })).toThrow();
    expect(() => CoverLetterSchema.parse({ subject: "s", greeting: "g", body, closing: "" })).toThrow();
  });

  it("CoverLetterSchema rejects a near-empty body (< 150 chars)", () => {
    expect(() =>
      CoverLetterSchema.parse({ subject: "s", greeting: "g", body: "too short", closing: "c" }),
    ).toThrow();
  });
});

describe("GenerationSchema", () => {
  // Zod 4 no longer lets a z.unknown() key go missing (Zod 3 did, and
  // normalizeCVData(undefined) then built an empty CV): a reply with no `cv`
  // is an invalid output, retried, not an empty résumé.
  it("rejects a reply that has no cv", () => {
    expect(GenerationSchema.safeParse({ evidence: [] }).success).toBe(false);
  });

  it("accepts a cv with or without evidence, and keeps the evidence as a list", () => {
    expect(GenerationSchema.parse({ cv: {} }).evidence).toEqual([]);
    expect(GenerationSchema.parse({ cv: {}, evidence: null }).evidence).toEqual([]);
    expect(GenerationSchema.parse({ cv: {}, evidence: [{ a: 1 }] }).evidence).toHaveLength(1);
  });
});
