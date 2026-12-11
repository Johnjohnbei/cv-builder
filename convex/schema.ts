import { defineSchema, defineTable } from "convex/server";
import { v } from "convex/values";
import { REQUIREMENT_KINDS } from "../src/shared/types";

// ─── Reusable validators ───

const personalInfoValidator = v.object({
  name: v.string(),
  email: v.string(),
  phone: v.optional(v.string()),
  location: v.optional(v.string()),
  title: v.optional(v.string()),
  summary: v.optional(v.string()),
  linkedin: v.optional(v.string()),
  github: v.optional(v.string()),
  website: v.optional(v.string()),
  photo_url: v.optional(v.string()),
  portfolio_url: v.optional(v.string()),
  portfolio_label: v.optional(v.string()),
  portfolio_anon_url: v.optional(v.string()),
  // The summary and the title as adapted and as imported (src/shared/types TextVersions)
  versions: v.optional(v.any()),
  // The years of experience the user wrote under the title: absent, the line
  // follows the CV's dates; empty, the user took it off the CV
  experience_years: v.optional(v.string()),
});

const educationValidator = v.object({
  school: v.string(),
  degree: v.string(),
  field: v.optional(v.string()),
  start_date: v.optional(v.string()),
  end_date: v.optional(v.string()),
});

const languageValidator = v.object({
  name: v.string(),
  proficiency: v.string(),
});

const designValidator = v.object({
  template: v.string(),
  primaryColor: v.string(),
  secondaryColor: v.string(),
  fontFamily: v.string(),
  pageLimit: v.optional(v.number()),
  showPhoto: v.optional(v.boolean()),
  // No longer written (settings that no renderer read, removed 2026-09-15).
  // Kept optional so documents saved before still validate.
  sectionTitleWeight: v.optional(v.string()),
  sectionTitleTransform: v.optional(v.string()),
  sectionTitleSpacing: v.optional(v.string()),
  paperSize: v.optional(v.string()),
  orientation: v.optional(v.string()),
  includedSections: v.optional(v.array(v.string())),
  // The "Mode ATS" toggle (removed 2026-09-15, arbitrage Q4) is gone from here
  // too: the snapshots of both deployments carry it in no document (measured
  // 2026-09-16, `npx convex export`, 17 documents each). A design read from a
  // guest's browser can still carry it, and migratedDesign drops it there.
});

/**
 * A requirement the user said they lack, kept whole on the CV (src/shared/types
 * DismissedRequirement). Its kind is one of the known ones: an unknown kind
 * would be read as a skill and take the user's text out.
 */
export const dismissedRequirementValidator = v.object({
  id: v.string(),
  label: v.string(),
  variants: v.array(v.string()),
  kind: v.union(...REQUIREMENT_KINDS.map(kind => v.literal(kind))),
});

// ─── Schema ───
// Note: experience and skills use v.any() because AI responses can include
// unpredictable extra fields (displayMode, kpi, intro, proficiency objects).
// Strict validation on those would break on AI output variations.

export default defineSchema({
  // Private requirements and their quotes, keyed by fingerprints; no complete offer or CV.
  atsAnalyses: defineTable({
    key: v.string(), token: v.string(), expiresAt: v.number(),
    requirements: v.optional(v.array(v.any())),
    // The recruiting company the same analysis read, checked against the offer when read back
    company: v.optional(v.string()),
  }).index('by_key', ['key']).index('by_expiry', ['expiresAt']),

  atsSources: defineTable({
    sourceId: v.string(), hash: v.optional(v.string()), reviewedHash: v.optional(v.string()),
    text: v.optional(v.string()), reviewedText: v.optional(v.string()),
    checkedAt: v.number(), changedAt: v.optional(v.number()), error: v.optional(v.string()),
  }).index('by_source', ['sourceId']),

  users: defineTable({
    userId: v.string(),
    email: v.string(),
    fullName: v.string(),
    baseCV: v.optional(v.any()),
    lastGeneratedCV: v.optional(v.any()),
    lastJobDescription: v.optional(v.string()),
    createdAt: v.string(),
    updatedAt: v.string(),
  }).index("by_userId", ["userId"]),

  cvs: defineTable({
    userId: v.string(),
    title: v.optional(v.string()),
    personal_info: personalInfoValidator,
    experience: v.array(v.any()),
    education: v.array(educationValidator),
    skills: v.array(v.any()),
    languages: v.array(languageValidator),
    design: v.optional(designValidator),
    jobDescription: v.optional(v.string()),
    detectedLanguage: v.optional(v.string()),
    languageOverride: v.optional(v.string()),
    // Per-language snapshot cache so a user can toggle FR↔EN instantly after
    // a save. Stored as `v.any()` because the inner shape mirrors CVData
    // content fields which can evolve.
    _translations: v.optional(v.any()),
    // Requirements the user said they lack: left out of the CV as it prints
    dismissedRequirements: v.optional(v.array(dismissedRequirementValidator)),
    // What the offer states and asks of nobody: out of the offer's list, so
    // out of the score's denominator. No text of the CV changes.
    notRequirements: v.optional(v.array(dismissedRequirementValidator)),
    generation: v.optional(v.any()),
    confirmedRequirements: v.optional(v.array(v.string())),
    createdAt: v.string(),
  }).index("by_userId", ["userId"]),

  coverLetters: defineTable({
    userId: v.string(), cvId: v.optional(v.id("cvs")), jobDescription: v.string(),
    offerFingerprint: v.optional(v.string()), companyName: v.optional(v.string()),
    companyStage: v.optional(v.string()), companyBusinessModel: v.optional(v.string()),
    motivation: v.optional(v.string()), writingSample: v.optional(v.string()), tone: v.optional(v.string()), cvSnapshot: v.optional(v.any()),
    subject: v.string(), greeting: v.string(), body: v.string(), closing: v.string(), createdAt: v.string(),
    revisions: v.optional(v.array(v.object({ subject: v.string(), greeting: v.string(), body: v.string(), closing: v.string() }))),
  }).index("by_userId", ["userId"])
    .index("by_application", ["userId", "cvId", "offerFingerprint"])
    .index("by_recent", ["userId", "createdAt"]),

  accessCodes: defineTable({
    code: v.string(),
    maxUses: v.number(),
    usedCount: v.number(),
    expiresAt: v.string(),
    createdAt: v.string(),
    label: v.optional(v.string()),
  }).index("by_code", ["code"]),

  accessRequests: defineTable({
    email: v.string(),
    message: v.optional(v.string()),
    createdAt: v.string(),
    // requestAccess is open to anyone: without this index it read the whole
    // table on every call, which is what a flood would have cost
  }).index("by_email", ["email"]).index("by_createdAt", ["createdAt"]),
});
