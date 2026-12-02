"use node";

import Anthropic, { APIConnectionTimeoutError, APIUserAbortError } from "@anthropic-ai/sdk";
import { ConvexError } from "convex/values";
import type { ZodType } from "zod";
import { getProviders, getModel, type AIProvider } from "./providers";
import { userError } from "../_shared/errors";

// ─── User-facing errors ─────────────────────────────────────────────
// Convex redacts plain Error messages in prod; ConvexError.data survives to the
// client. Every user-facing throw goes through userError() (owner:
// convex/_shared/errors.ts, importable from queries and mutations too) so the
// French message + a stable code reach the UI (read via getUserErrorMessage).

/** A ConvexError carrying userMessage, or a legacy plain Error with a French
 *  user-facing message (e.g. normalizers.ts) converted at the boundary so the
 *  text survives Convex prod redaction. Null when not user-facing. */
function toUserFacing(e: unknown): ConvexError<{ userMessage: string; code: string }> | null {
  if (e instanceof ConvexError && typeof (e.data as any)?.userMessage === "string") {
    return e as ConvexError<{ userMessage: string; code: string }>;
  }
  if (e instanceof Error && e.message.startsWith("L'IA a retourné")) {
    return userError(e.message, "AI_INVALID_OUTPUT");
  }
  return null;
}

// ─── Reliability policy ─────────────────────────────────────────────
// Claude is the only provider since 2026-08-16 (see providers.ts for the
// measurements that removed Gemini). The loop is kept, and still matters:
// NEVER wait on a non-last provider, and give the LAST one exactly one retry
// with retry-after-aware backoff, because there is nothing left to fall back
// to. With a single provider that means Claude gets its retry — which is why
// a second provider, if ever added, must go AFTER it and not before.
//
// The SDK defaults to 2 internal retries with exponential backoff, which is
// why "fail fast" used to be slow in practice: a 429 burned ~30s inside the
// SDK before our own loop even saw it. maxRetries: 0 gives the loop full
// control.

// Claude streaming on a >15k-char CV can take ~4 min (K004). The worst case is
// timeout + capped retry-after + timeout, which must stay under the 10-minute
// Convex action limit: at 300 s each it reached 620 s and Convex killed the
// action before our French error could be sent. 270 + 20 + 270 = 560 s.
// The bound is an abort signal on the whole stream: the SDK's own `timeout`
// is cleared once the response headers arrive, so it never bounded the body.
const ANTHROPIC_TIMEOUT_MS = 270_000;
const LAST_PROVIDER_BACKOFF_MS = 5_000;
const MAX_RETRY_AFTER_MS = 20_000;
/**
 * Longest one AI call can take, retry included: what an action must leave room
 * for. Counts one provider (two attempts); a provider added before the last
 * one adds a full timeout (chat.test.ts checks the count).
 */
export const AI_CALL_WORST_CASE_MS =
  ANTHROPIC_TIMEOUT_MS + Math.max(MAX_RETRY_AFTER_MS, LAST_PROVIDER_BACKOFF_MS) + ANTHROPIC_TIMEOUT_MS;

/** An attempt with less time than this left before its deadline is not started (and not billed) */
const MIN_ATTEMPT_MS = { default: 60_000, fast: 5_000 } as const;

/**
 * How long one action may spend on its AI calls, retries included. A Convex
 * action stops at ten minutes; without this, a call that retried twice could
 * run for about nineteen minutes and die with no message for the user.
 */
export const ACTION_DEADLINE_MS = 570_000;

const DEADLINE_MSG = "L'IA n'a pas répondu dans le temps imparti. Réessayez dans une minute.";
const ALL_PROVIDERS_FAILED_MSG =
  "Les services IA sont momentanément indisponibles. Réessayez dans une minute.";

/** Extract an HTTP status from Anthropic SDK errors (they expose `status`). */
function errorStatus(e: any): number | undefined {
  const status = e?.status ?? e?.response?.status;
  if (typeof status === "number") return status;
  const fromMessage = e?.message?.match(/\b(\d{3}) status\b/)?.[1];
  return fromMessage ? Number(fromMessage) : undefined;
}

/** Retryable = transient server/quota trouble, or a connection/timeout error (no status). */
export function isRetryable(e: any): boolean {
  // A declined request is declined again: a retry only bills the refusal twice
  if (e?.data?.code === "AI_REFUSED") return false;
  const status = errorStatus(e);
  if (status === undefined) return true; // timeout / connection reset / DNS
  return [429, 500, 502, 503, 529].includes(status);
}

/** Honor retry-after when the provider sends one (capped), else fixed backoff. */
export function retryDelayMs(e: any): number {
  const header = e?.headers?.["retry-after"] ?? e?.headers?.get?.("retry-after");
  const seconds = Number(header);
  if (Number.isFinite(seconds) && seconds > 0) {
    return Math.min(seconds * 1000, MAX_RETRY_AFTER_MS);
  }
  return LAST_PROVIDER_BACKOFF_MS;
}

export function safeParseJSON(text: string | undefined | null, _fallback: any = {}): any {
  if (!text) throw userError("L'IA a retourné une réponse vide. Veuillez réessayer.", "AI_EMPTY_OUTPUT");

  // Sometimes the model wraps JSON in ```json ... ``` markdown blocks
  let cleaned = text.trim();
  if (cleaned.startsWith("```")) {
    cleaned = cleaned.replace(/^```(?:json)?\s*\n?/, "").replace(/\n?```\s*$/, "");
  }

  try {
    return JSON.parse(cleaned);
  } catch {
    // A sentence before the object ("Voici le JSON :") threw away a whole
    // generation that was otherwise valid. The outermost braces, and only when
    // they parse: a half-answer still fails, as it must.
    const start = cleaned.indexOf("{");
    const end = cleaned.lastIndexOf("}");
    if (start >= 0 && end > start) {
      try {
        return JSON.parse(cleaned.slice(start, end + 1));
      } catch { /* falls through to the error below */ }
    }
  }
  try {
    return JSON.parse(cleaned);
  } catch (e) {
    // The length and the shape, never the text: a model's answer starts with
    // personal_info, so 300 characters of it is the candidate's name, email
    // and phone number, written to the production logs.
    console.error(`Failed to parse AI response as JSON: ${text.length} characters, starting with ${JSON.stringify(text.slice(0, 20))}`);
    throw userError("L'IA a retourné une réponse invalide. Veuillez réessayer.", "AI_INVALID_OUTPUT");
  }
}

/**
 * `fn` gets the time an attempt may take: the call timeout, cut to what is left
 * before `deadlineAt` (epoch ms), so a pipeline of calls ends before the action
 * limit. No attempt and no retry starts with less than `minAttemptMs` left:
 * a long call cut short is billed for nothing.
 */
export async function withRetry<T>(
  fn: (provider: AIProvider, timeoutMs: number) => Promise<T>,
  deadlineAt = Infinity,
  minAttemptMs: number = MIN_ATTEMPT_MS.fast,
): Promise<T> {
  let providers: AIProvider[];
  try {
    providers = getProviders();
  } catch (e) {
    // A missing API key used to escape as a plain Error, redacted into a generic failure
    console.error("[ai] provider configuration:", e);
    throw userError(ALL_PROVIDERS_FAILED_MSG, "AI_UNAVAILABLE");
  }
  let lastError: any;
  let outOfTime = false;

  for (let i = 0; i < providers.length; i++) {
    const provider = providers[i];
    const isLastProvider = i === providers.length - 1;
    const name = "claude";
    const maxAttempts = isLastProvider ? 2 : 1;

    for (let attempt = 0; attempt < maxAttempts; attempt++) {
      const timeoutMs = Math.min(ANTHROPIC_TIMEOUT_MS, deadlineAt - Date.now());
      if (timeoutMs < minAttemptMs) {
        console.log(`[ai] ${name} not called: ${Math.max(0, timeoutMs)}ms left before the deadline`);
        outOfTime = true;
        break;
      }
      const startedAt = Date.now();
      try {
        const result = await fn(provider, timeoutMs);
        console.log(`[ai] ${name} ok in ${Date.now() - startedAt}ms`);
        return result;
      } catch (e: any) {
        lastError = e;
        const status = errorStatus(e) ?? "no-status";
        const elapsed = Date.now() - startedAt;

        const delay = retryDelayMs(e);
        if (isLastProvider && attempt === 0 && isRetryable(e) && Date.now() + delay + minAttemptMs <= deadlineAt) {
          console.log(`[ai] ${name} failed (${status}) after ${elapsed}ms, last provider — retrying in ${delay}ms...`);
          await new Promise((r) => setTimeout(r, delay));
          continue;
        }

        console.log(`[ai] ${name} failed (${status}) after ${elapsed}ms${isLastProvider ? "" : ", falling through to next provider"}: ${e?.message?.slice(0, 200)}`);
        break;
      }
    }
  }

  console.error("[ai] all providers failed:", lastError);
  // Surface the already-French user-facing errors (empty/invalid response),
  // hide raw SDK errors behind a clear generic one.
  // No attempt could start, or the last one was cut off by the deadline itself
  // The SDK's abort and timeout errors are named "Error": only their class tells them apart
  const cutOff = lastError instanceof APIUserAbortError || lastError instanceof APIConnectionTimeoutError
    || ["AbortError", "TimeoutError"].includes(lastError?.name);
  const cutByDeadline = cutOff && deadlineAt - Date.now() < minAttemptMs;
  if ((outOfTime && !lastError) || cutByDeadline) throw userError(DEADLINE_MSG, "AI_TIMEOUT");
  throw toUserFacing(lastError) ?? userError(ALL_PROVIDERS_FAILED_MSG, "AI_UNAVAILABLE");
}

// ─── Anthropic response extraction ─────────────────────────────────
// Messages API returns `{ content: [{ type: "text", text: "..." }, ...] }`.
// Claude 5 thinks by default, so a response can begin with `thinking` blocks:
// the answer is the first block of type "text", never the first block. With no
// text block, return an empty string: both callers then throw AI_EMPTY_OUTPUT
// (safeParseJSON in the chatJSON path, chatText itself for prose).
function extractAnthropicText(response: Anthropic.Message): string {
  return response.content.find((b): b is Anthropic.TextBlock => b.type === "text")?.text ?? "";
}

// ─── Per-provider raw calls ─────────────────────────────────────────

async function rawChatText(provider: AIProvider, prompt: string, speed: "default" | "fast", timeoutMs: number): Promise<string> {
  // max_tokens 30000 requires streaming — client.messages.create() throws
  // "Streaming is required..." (K004). stream().finalMessage() is mandatory.
  // `timeout` still bounds the wait for headers and is sent to the API as
  // X-Stainless-Timeout; the signal below bounds the body.
  const client = new Anthropic({ apiKey: provider.apiKey, timeout: timeoutMs, maxRetries: 0 });
  const stream = client.messages.stream(
    {
      model: getModel(speed, provider),
      max_tokens: 30000,
      // No `temperature`: Claude 5 answers 400 to any value but its default (it
      // was 0 for JSON, 0.5 for prose). What must not move between two runs is
      // held by code (the schemas, the truth guard, the shared extraction), not
      // by sampling. Claude 5 also thinks by default, inside max_tokens: `low`
      // keeps that short, these calls extract and write, they do not plan.
      output_config: { effort: "low" },
      messages: [{ role: "user", content: prompt }],
    },
    { signal: AbortSignal.timeout(timeoutMs) },
  );
  // One parseable line per billed call: cost is read from the Convex logs,
  // never deduced from the code. Sum the lines: a retry is billed again.
  // The last snapshot is kept here because stream.currentMessage is already
  // cleared when a body ends without message_stop.
  let partial: Anthropic.Message | undefined;
  stream.on("streamEvent", (_event, snapshot) => { partial = snapshot; });
  let message: Anthropic.Message;
  try {
    message = await stream.finalMessage();
  } catch (e) {
    // An interrupted stream (abort, dropped connection) was billed too. Its
    // output_tokens is usually still the message_start value (the API sends
    // the real count at the end), so the produced text length is logged beside it.
    if (partial) {
      const output_chars = partial.content.reduce((n, b) => n + (b.type === "text" ? b.text.length : 0), 0);
      console.log("[ai] usage", JSON.stringify({ model: partial.model, usage: partial.usage, output_chars, partial: true }));
    }
    throw e;
  }
  console.log("[ai] usage", JSON.stringify({ model: message.model, usage: message.usage, stop_reason: message.stop_reason }));
  // Claude 5 runs safety classifiers: a declined request is a 200 with no text,
  // which would otherwise surface as an "empty response" nobody can act on.
  if (message.stop_reason === "refusal") {
    throw userError("L'IA a refusé de traiter cette demande. Reformulez votre texte puis réessayez.", "AI_REFUSED");
  }
  // Stopped on the token ceiling: the text is cut, so JSON never parses and
  // prose ends mid-sentence. Thrown here, the call is retried like any other
  // provider failure instead of surfacing a truncated answer as a result.
  if (message.stop_reason === "max_tokens") {
    throw userError("L'IA a été coupée avant la fin de sa réponse. Veuillez réessayer.", "AI_TRUNCATED_OUTPUT");
  }
  return extractAnthropicText(message);
}

async function rawChatJSON(provider: AIProvider, prompt: string, speed: "default" | "fast", timeoutMs: number): Promise<any> {
  return safeParseJSON(await rawChatText(provider, prompt, speed, timeoutMs));
}

// ─── Public API ─────────────────────────────────────────────────────

/**
 * chatJSON + an arbitrary transform (validator/normalizer) run INSIDE the retry
 * loop. If `transform` throws — e.g. normalizeCVData rejecting a malformed CV
 * via CVDataSchema — that counts as a provider failure and we fall through to
 * the next provider instead of surfacing the error on the first bad response.
 * Use this (not a chat call followed by an out-of-loop normalize) whenever the
 * shape must be validated, so validation shares the same fallback as the call.
 * `deadlineAt` (epoch ms) bounds the call, its retry included.
 */
export async function chatJSONThen<T>(
  prompt: string,
  transform: (raw: any) => T,
  speed: "default" | "fast" = "default",
  deadlineAt?: number,
): Promise<T> {
  return withRetry(async (provider, timeoutMs) => {
    const raw = await rawChatJSON(provider, prompt, speed, timeoutMs);
    return transform(raw);
  }, deadlineAt, MIN_ATTEMPT_MS[speed]);
}

/**
 * chatJSON + Zod validation INSIDE the retry loop: a response that parses as
 * JSON but doesn't match the schema counts as a provider failure, so we fall
 * through to the next provider (or retry the last one) instead of surfacing
 * "format invalide, réessayez" to the user on the first bad shape.
 */
export async function chatJSONSchema<T>(
  prompt: string,
  schema: ZodType<T>,
  speed: "default" | "fast" = "default",
  deadlineAt?: number,
): Promise<T> {
  return withRetry(async (provider, timeoutMs) => {
    const raw = await rawChatJSON(provider, prompt, speed, timeoutMs);
    const parsed = schema.safeParse(raw);
    if (!parsed.success) {
      console.warn("[ai] claude JSON failed schema validation:", parsed.error.message.slice(0, 300));
      throw userError("L'IA a retourné une réponse invalide. Veuillez réessayer.", "AI_INVALID_OUTPUT");
    }
    return parsed.data;
  }, deadlineAt, MIN_ATTEMPT_MS[speed]);
}

export async function chatText(prompt: string, speed: "default" | "fast" = "default", deadlineAt?: number): Promise<string> {
  return withRetry(async (provider, timeoutMs) => {
    const text = await rawChatText(provider, prompt, speed, timeoutMs);
    // An empty answer is a failed call, retried, not a result: it used to reach
    // the dashboard as an empty job offer.
    if (!text.trim()) throw userError("L'IA a retourné une réponse vide. Veuillez réessayer.", "AI_EMPTY_OUTPUT");
    return text;
  }, deadlineAt, MIN_ATTEMPT_MS[speed]);
}
