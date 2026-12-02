import { describe, it, expect, vi, beforeEach, afterEach } from "vitest";

// Action handlers run through `_handler` (Convex keeps it there), with the
// access check, the URL checks and the AI call mocked at their module seams.
const mocks = vi.hoisted(() => ({
  verifyAccessCode: vi.fn(),
  isPublicUrl: vi.fn(),
  /** What the model answers to chatJSONThen */
  aiAnswer: undefined as unknown,
  chatJSONThen: vi.fn(),
  chatText: vi.fn(),
  /** The letter's call: its prompt is what the letter tests read */
  chatJSONSchema: vi.fn(),
}));

vi.mock("../auth", () => ({ verifyAccessCode: mocks.verifyAccessCode }));
vi.mock("../publicUrl", async (importOriginal) => ({
  ...(await importOriginal<typeof import("../publicUrl")>()),
  isPublicUrl: mocks.isPublicUrl,
}));
vi.mock("../chat", async (importOriginal) => ({
  ...(await importOriginal<typeof import("../chat")>()),
  chatJSONThen: mocks.chatJSONThen,
  chatText: mocks.chatText,
  chatJSONSchema: mocks.chatJSONSchema,
}));

import {
  extractCVDataFromPDF, extractJobDescriptionFromURL, extractJobRequirements, generateCoverLetter, tailorCV, translateCV,
} from "../../ai";

const actionContext = (requirements?: unknown[]) => ({
  auth: { getUserIdentity: async () => ({ issuer: 'test', subject: 'alex' }) },
  runMutation: vi.fn(async () => requirements ? { state: 'ready', requirements } : { state: 'acquired' }),
});

const handlerOf = <A, R>(action: unknown) => (action as { _handler: (ctx: unknown, args: A) => Promise<R> })._handler;

beforeEach(() => {
  mocks.verifyAccessCode.mockReset().mockResolvedValue(undefined);
  mocks.isPublicUrl.mockReset().mockResolvedValue(false);
  mocks.chatJSONThen.mockReset().mockImplementation(async (_prompt: string, transform: (raw: unknown) => unknown) =>
    transform(mocks.aiAnswer));
});

// The order of the URL checks around the access code is the guarantee under
// test: offline checks before the code (a bad link costs no use), DNS after it
// (an anonymous caller cannot probe DNS).
describe("extractJobDescriptionFromURL: URL checks around the access code", () => {
  const run = (url: string) => handlerOf<{ url: string }, string>(extractJobDescriptionFromURL)({}, { url });

  it.each(["not a url", "http://10.0.0.1/", "http://localhost:3000/"])(
    "refuses %s before the access code is used",
    async (url) => {
      await expect(run(url)).rejects.toMatchObject({ data: { code: "URL_INVALID" } });
      expect(mocks.verifyAccessCode).not.toHaveBeenCalled();
      expect(mocks.isPublicUrl).not.toHaveBeenCalled();
    },
  );

  it("never resolves a name for a caller the access check refuses", async () => {
    mocks.verifyAccessCode.mockRejectedValue(new Error("ACCESS_CODE_REQUIRED"));
    await expect(run("https://jobs.example/offre")).rejects.toThrow("ACCESS_CODE_REQUIRED");
    expect(mocks.isPublicUrl).not.toHaveBeenCalled();
  });

  it("resolves the name only after the access code, and refuses a non-public one", async () => {
    await expect(run("https://jobs.example/offre")).rejects.toMatchObject({ data: { code: "URL_UNREACHABLE" } });
    expect(mocks.verifyAccessCode.mock.invocationCallOrder[0]).toBeLessThan(mocks.isPublicUrl.mock.invocationCallOrder[0]);
  });
});

describe("extractJobDescriptionFromURL: Jina first, then the page itself", () => {
  const run = (url: string) => handlerOf<{ url: string }, string>(extractJobDescriptionFromURL)({}, { url });
  const OFFER_PAGE = "<html><script>track()</script><h1>Product Designer Senior</h1><p>Maîtrise de Figma, 5 ans d'expérience.</p></html>";

  beforeEach(() => {
    mocks.isPublicUrl.mockResolvedValue(true);
    mocks.chatText.mockReset().mockResolvedValue("Offre structurée");
  });
  afterEach(() => vi.unstubAllGlobals());

  /** fetch answering Jina with `jina`, the page itself with `page` */
  const stubFetch = (jina: () => Promise<Response>, page: () => Promise<Response>) =>
    vi.stubGlobal("fetch", vi.fn((url: unknown) => (String(url).startsWith("https://r.jina.ai/") ? jina() : page())));

  it("falls back to the page when Jina refuses, and hands its text to the model", async () => {
    stubFetch(async () => new Response("", { status: 429 }), async () => new Response(OFFER_PAGE, { status: 200 }));

    await expect(run("https://jobs.example/offre")).resolves.toBe("Offre structurée");

    const prompt = mocks.chatText.mock.calls[0][0] as string;
    expect(prompt).toContain("Product Designer Senior Maîtrise de Figma, 5 ans d'expérience.");
    expect(prompt).not.toContain("track()");
  });

  it("uses Jina's text when it answers, cut to 15 000 characters", async () => {
    const page = vi.fn();
    const head = "Offre Product Designer ";
    stubFetch(async () => new Response(`${head}${"x".repeat(20_000)}`, { status: 200 }), page);

    await run("https://jobs.example/offre");

    const prompt = mocks.chatText.mock.calls[0][0] as string;
    expect(prompt).toContain(head + "x".repeat(15_000 - head.length));
    expect(prompt).not.toContain("x".repeat(15_000 - head.length + 1));
    expect(page).not.toHaveBeenCalled();
  });

  it("cancels the body of a Jina refusal before falling back", async () => {
    const cancel = vi.fn();
    const refused = new Response(new ReadableStream<Uint8Array>({ pull() {}, cancel }), { status: 429 });
    stubFetch(async () => refused, async () => new Response(OFFER_PAGE, { status: 200 }));

    await run("https://jobs.example/offre");

    expect(cancel).toHaveBeenCalled();
  });

  it("reports a page it could not read, instead of sending nothing to the model", async () => {
    stubFetch(async () => new Response("", { status: 429 }), async () => { throw new Error("socket hang up"); });

    await expect(run("https://jobs.example/offre")).rejects.toMatchObject({ data: { code: "URL_EXTRACT_FAILED" } });
    expect(mocks.chatText).not.toHaveBeenCalled();
  });
});

describe("extractCVDataFromPDF", () => {
  // A PDF headline is cut to its first part at import, and only there
  it("cuts a long headline read from a PDF to its first part", async () => {
    mocks.aiAnswer = { personal_info: { name: "Alex", email: "a@b.c", title: "Product Designer | UX Research | Design Systems | B2B SaaS" }, experience: [], education: [], skills: [], languages: [] };
    const result = await handlerOf<Record<string, unknown>, { personal_info: { title?: string } }>(extractCVDataFromPDF)({}, { pdfText: "CV" });
    expect(result.personal_info.title).toBe("Product Designer");
  });
});

describe("extractJobRequirements", () => {
  const OFFER = "Product Designer Senior. Requis : maîtrise de Figma.";
  const run = (jobDescription: string) =>
    handlerOf<{ jobDescription: string }, { requirements: { id: string }[] }>(extractJobRequirements)(actionContext(), { jobDescription });
  const requirement = (label: string, quote: string) => ({ label, kind: "tool", importance: "required", quote });

  it("returns the requirements the offer states, from the fast model", async () => {
    mocks.aiAnswer = { requirements: [requirement("Figma", "maîtrise de Figma"), requirement("Kubernetes", "Kubernetes")] };

    const { requirements } = await run(OFFER);

    expect(requirements.map(r => r.id)).toEqual(["figma"]);
    expect(mocks.chatJSONThen).toHaveBeenCalledWith(expect.stringContaining(OFFER), expect.any(Function), "fast", expect.any(Number));
  });

  it("checks the access code before any paid call", async () => {
    mocks.verifyAccessCode.mockRejectedValue(new Error("ACCESS_CODE_REQUIRED"));
    await expect(run(OFFER)).rejects.toThrow("ACCESS_CODE_REQUIRED");
    expect(mocks.chatJSONThen).not.toHaveBeenCalled();
  });

  it("refuses an offer too long before the access code is used", async () => {
    await expect(run("x".repeat(20_001))).rejects.toMatchObject({ data: { code: "INPUT_TOO_LONG" } });
    expect(mocks.verifyAccessCode).not.toHaveBeenCalled();
  });

  // Thrown inside the transform, so chatJSONThen retries the call once
  it.each([
    ["no requirement the offer states", { requirements: [requirement("Kubernetes", "Kubernetes")] }],
    ["a malformed root", { requirements: null }],
    ["a list instead of an object", [requirement("Figma", "maîtrise de Figma")]],
  ])("treats an answer with %s as invalid", async (_case, answer) => {
    mocks.aiAnswer = answer;
    await expect(run(OFFER)).rejects.toMatchObject({ data: { code: "AI_INVALID_OUTPUT" } });
  });
});

describe("tailorCV", () => {
  const OFFER = "Product Designer. Requis : Figma.";
  const BASE = {
    personal_info: { name: "Alex", email: "alex@example.com", portfolio_url: "https://alex.design", portfolio_label: "Portfolio" },
    experience: [{ company: "Acme", position: "Designer", start_date: "2020-01", current: true, description: ["Maquettes Figma"] }],
    education: [], skills: [], languages: [],
    design: { template: "TEMPLATE_E" },
    _translations: { en: { personal_info: { name: "Alex" } } },
  };
  const FIGMA = { label: "Figma", kind: "tool", importance: "required", quote: "Figma" };
  type Result = { cv: Record<string, any>; requirements: { id: string }[]; report: { score: number | null } };
  const run = (args: Record<string, unknown> = {}) =>
    handlerOf<Record<string, unknown>, Result>(tailorCV)(actionContext([FIGMA]), { baseData: BASE, jobDescription: OFFER, requirements: [FIGMA], ...args });

  it("checks the access code before any paid call", async () => {
    mocks.verifyAccessCode.mockRejectedValue(new Error("ACCESS_CODE_REQUIRED"));
    await expect(run()).rejects.toThrow("ACCESS_CODE_REQUIRED");
    expect(mocks.chatJSONThen).not.toHaveBeenCalled();
  });

  it("refuses an offer too long before the access code is used", async () => {
    await expect(run({ jobDescription: "x".repeat(20_001) })).rejects.toMatchObject({ data: { code: "INPUT_TOO_LONG" } });
    expect(mocks.verifyAccessCode).not.toHaveBeenCalled();
  });

  // Both travel as v.any(): nothing else bounds what the prompt will carry
  it("refuses a CV or a requirement list too big, before the access code is used", async () => {
    const huge = { ...BASE, personal_info: { ...BASE.personal_info, summary: "x".repeat(60_001) } };
    await expect(run({ baseData: huge })).rejects.toMatchObject({ data: { code: "INPUT_TOO_LONG" } });
    await expect(run({ requirements: Array.from({ length: 101 }, () => FIGMA) })).rejects.toMatchObject({ data: { code: "INPUT_TOO_LONG" } });
    expect(mocks.verifyAccessCode).not.toHaveBeenCalled();
  });

  // The photo is never sent, so its weight is not what the bound counts
  it("bounds the CV as the prompt carries it, photo left out", async () => {
    const withPhoto = { ...BASE, personal_info: { ...BASE.personal_info, photo_url: `data:image/png;base64,${"A".repeat(60_001)}` } };
    mocks.aiAnswer = { cv: { ...BASE, personal_info: { name: "Alex", email: "alex@example.com" } }, evidence: [] };
    await expect(run({ baseData: withPhoto })).resolves.toBeDefined();
  });

  it("sends no portfolio or stale translation to the model, and returns them restored with the design and the report", async () => {
    const { design: _design, _translations: _stale, ...content } = BASE;
    mocks.aiAnswer = { cv: { ...content, personal_info: { name: "Alex", email: "alex@example.com" } }, evidence: [] };

    const result = await run();

    const prompt = mocks.chatJSONThen.mock.calls[0][0] as string;
    expect(prompt).not.toContain("alex.design");
    expect(prompt).not.toContain("_translations");
    expect(result.cv.personal_info.portfolio_url).toBe("https://alex.design");
    expect(result.cv.design).toEqual({ template: "TEMPLATE_E" });
    expect(result.cv._translations).toBeUndefined();
    expect(result.cv.detectedLanguage).toBe("fr");
    expect(result.requirements.map(r => r.id)).toEqual(["figma"]);
    expect(result.report.score).toBe(100);
  });

  // Chosen on the dashboard: the CV comes back written, and labelled, in it
  it("returns the CV in the language the user chose, whatever the offer's", async () => {
    mocks.aiAnswer = { cv: { ...BASE, personal_info: { name: "Alex", email: "alex@example.com" } }, evidence: [] };
    const result = await run({ language: "en" });
    expect(result.cv.detectedLanguage).toBe("en");
  });
});

describe("translateCV", () => {
  const CV = {
    personal_info: { name: "Alex", email: "alex@example.com", location: "Paris, France", portfolio_url: "https://alex.design" },
    experience: [{ company: "Acme", position: "Designer", location: "Paris", start_date: "2020-01", current: true, description: ["Maquettes Figma"] }],
    education: [], skills: [], languages: [],
  };

  // A translation that left the place out printed a CV without "Paris, France"
  it("keeps the source's contacts and places, whatever the translation answers", async () => {
    mocks.aiAnswer = {
      personal_info: { name: "Alex", email: "other@example.com" },
      experience: [{ company: "Acme Inc", position: "Designer", start_date: "2021-01", current: true, description: ["Figma mockups"] }],
      education: [], skills: [], languages: [],
    };
    const result = await handlerOf<Record<string, unknown>, { personal_info: Record<string, unknown>; experience: Record<string, unknown>[] }>(translateCV)(
      {}, { cvData: CV, targetLanguage: "en" },
    );
    expect(result.personal_info).toMatchObject({ email: "alex@example.com", location: "Paris, France", portfolio_url: "https://alex.design" });
    expect(result.experience[0]).toMatchObject({ company: "Acme", location: "Paris", start_date: "2020-01", description: ["Figma mockups"] });
  });

  // "Londres" is "London" in English: a place the translation writes is its own
  it("keeps a place the translation writes", async () => {
    mocks.aiAnswer = {
      personal_info: { name: "Alex", email: "alex@example.com", location: "Paris, France" },
      experience: [{ company: "Acme", position: "Designer", location: "London", start_date: "2020-01", current: true, description: ["Figma mockups"] }],
      education: [], skills: [], languages: [],
    };
    const result = await handlerOf<Record<string, unknown>, { experience: Record<string, unknown>[] }>(translateCV)({}, { cvData: CV, targetLanguage: "en" });
    expect(result.experience[0].location).toBe("London");
  });

  it("never keeps a place the source does not give", async () => {
    const noPlace = { ...CV, personal_info: { ...CV.personal_info, location: "" } };
    mocks.aiAnswer = { ...CV, personal_info: { name: "Alex", email: "alex@example.com", location: "Lyon, France" } };
    const result = await handlerOf<Record<string, unknown>, { personal_info: Record<string, unknown> }>(translateCV)({}, { cvData: noPlace, targetLanguage: "en" });
    expect(result.personal_info.location).toBe("");
  });

  // A long headline was cut in the translated language only
  it("keeps a long title whole in the translation", async () => {
    const title = "Product Designer | UX Research | Design Systems | B2B SaaS";
    mocks.aiAnswer = { ...CV, personal_info: { ...CV.personal_info, title } };
    const result = await handlerOf<Record<string, unknown>, { personal_info: Record<string, unknown> }>(translateCV)({}, { cvData: { ...CV, personal_info: { ...CV.personal_info, title } }, targetLanguage: "en" });
    expect(result.personal_info.title).toBe(title);
  });

  // Paired by place, every experience after a dropped one took its neighbour's employer and dates
  it("rejects a translation that drops an experience, so the call is retried", async () => {
    mocks.aiAnswer = { personal_info: { name: "Alex", email: "alex@example.com" }, experience: [], education: [], skills: [], languages: [] };
    await expect(handlerOf<Record<string, unknown>, unknown>(translateCV)({}, { cvData: CV, targetLanguage: "en" }))
      .rejects.toMatchObject({ data: { code: "AI_INVALID_OUTPUT" } });
  });
});

describe("generateCoverLetter: language", () => {
  // One application, one language: a caller that does not say it gets the CV's, never the offer's
  it("writes in the CV's language when the caller gives none", async () => {
    mocks.chatJSONSchema.mockReset().mockResolvedValue({ subject: "s", greeting: "g", body: "b", closing: "c" });
    const cvData = { personal_info: { name: "Alex", email: "a@b.c" }, experience: [], education: [], skills: [], languages: [], detectedLanguage: "en" };
    await handlerOf<Record<string, unknown>, unknown>(generateCoverLetter)({}, { cvData, jobDescription: "Nous recherchons un designer produit pour notre équipe à Paris, en CDI." });
    expect(String(mocks.chatJSONSchema.mock.calls[0][0])).toContain("ENGLISH OUTPUT ONLY");
  });

  // A letter is prose a person reads: the fast model extracts and checks, it does not write (owner's rule, 2026-12-02)
  it("writes the letter on the default model, never the fast one", async () => {
    mocks.chatJSONSchema.mockReset().mockResolvedValue({ subject: "s", greeting: "g", body: "b", closing: "c" });
    const cvData = { personal_info: { name: "Alex", email: "a@b.c" }, experience: [], education: [], skills: [], languages: [], detectedLanguage: "en" };
    await handlerOf<Record<string, unknown>, unknown>(generateCoverLetter)({}, { cvData, jobDescription: "Nous recherchons un designer produit pour notre équipe à Paris, en CDI." });
    expect(mocks.chatJSONSchema.mock.calls[0][2]).toBe("default");
  });
});

describe("the editor's own state in a prompt", () => {
  // A dismissed requirement's adapted text, read from a version, came back in the letter
  it("sends neither the versions nor the dismissed requirements to the letter or the translation", async () => {
    const cvData = {
      personal_info: { name: "Alex", email: "alex@example.com", summary: "Designer produit.", versions: { summary: { adapted: "Expert Kubernetes.", original: "Designer produit." } } },
      experience: [{ company: "Acme", position: "Designer", start_date: "2020", current: true, description: ["Maquettes"], versions: { adapted: { description: ["Déployé Kubernetes"] }, original: { description: ["Maquettes"] } } }],
      education: [], skills: [], languages: [], dismissedRequirements: ["kubernetes"],
    };
    mocks.chatJSONSchema.mockReset().mockResolvedValue({ subject: "s", greeting: "g", body: "b", closing: "c" });
    await handlerOf<Record<string, unknown>, unknown>(generateCoverLetter)({}, { cvData, jobDescription: "Designer produit, Kubernetes requis." });
    mocks.aiAnswer = { ...cvData, versions: undefined };
    await handlerOf<Record<string, unknown>, unknown>(translateCV)({}, { cvData, targetLanguage: "en" }).catch(() => undefined);
    const prompts = [...mocks.chatJSONSchema.mock.calls, ...mocks.chatJSONThen.mock.calls].map(call => String(call[0]));
    // The letter's prompt and the translation's, both read
    expect(mocks.chatJSONSchema).toHaveBeenCalledTimes(1);
    expect(prompts.length).toBe(2);
    for (const prompt of prompts) {
      expect(prompt).not.toContain("Expert Kubernetes");
      expect(prompt).not.toContain("Déployé Kubernetes");
      expect(prompt).not.toContain("dismissedRequirements");
    }
  });
});

describe("bounds on every action that puts a CV in a prompt", () => {
  const CV = { personal_info: { name: "Alex", email: "alex@example.com" }, experience: [], education: [], skills: [], languages: [] };
  const huge = { ...CV, personal_info: { ...CV.personal_info, summary: "x".repeat(60_001) } };

  it("refuses an oversized CV before the access code, on the letter and the translation", async () => {
    await expect(handlerOf<Record<string, unknown>, unknown>(generateCoverLetter)({}, { cvData: huge, jobDescription: "Designer" }))
      .rejects.toMatchObject({ data: { code: "INPUT_TOO_LONG" } });
    await expect(handlerOf<Record<string, unknown>, unknown>(translateCV)({}, { cvData: huge, targetLanguage: "en" }))
      .rejects.toMatchObject({ data: { code: "INPUT_TOO_LONG" } });
    expect(mocks.verifyAccessCode).not.toHaveBeenCalled();
  });

  // The arguments travel as v.any(): a value JSON cannot write is not a crash
  it("reads a CV it cannot even serialise as an unreadable CV", async () => {
    await expect(handlerOf<Record<string, unknown>, unknown>(translateCV)({}, {
      cvData: { personal_info: { name: 1n } }, targetLanguage: "en",
    })).rejects.toMatchObject({ data: { code: "CV_INVALID" } });
  });
});


describe('letter revision boundaries', () => {
  const cvData = { personal_info: { name: 'Alex' }, experience: [], education: [], skills: [], languages: [] };
  const previous = { subject: 'Objet', greeting: 'Bonjour', body: 'Un début. Un passage. Une fin.', closing: 'Merci' };
  const run = (extra: Record<string, unknown>) => handlerOf<Record<string, unknown>, any>(generateCoverLetter)({}, { cvData, jobDescription: 'Offre designer', ...extra });
  it('rejects invalid selections and oversized motivation before paid access', async () => {
    await expect(run({ motivation: 'x'.repeat(2001) })).rejects.toMatchObject({ data: { code: 'INPUT_TOO_LONG' } });
    await expect(run({ operation: 'rephrase', previous, selection: { field: 'body', start: 0, end: 999 } })).rejects.toMatchObject({ data: { code: 'LETTER_INVALID_SELECTION' } });
    expect(mocks.verifyAccessCode).not.toHaveBeenCalled();
  });
  it('changes only the selected range, regardless of other model fields', async () => {
    mocks.chatJSONSchema.mockImplementation(async (_prompt, schema) => schema.parse({ subject: '', greeting: '', body: 'Texte', closing: '' }));
    const result = await run({ operation: 'rephrase', previous, selection: { field: 'body', start: 10, end: 20 } });
    expect(result).toEqual({ ...previous, body: previous.body.slice(0, 10) + 'Texte' + previous.body.slice(20) });
  });
  it('rejects a shortening that is longer instead of overwriting the original', async () => {
    mocks.chatJSONSchema.mockResolvedValue(previous);
    await expect(run({ operation: 'shorten', previous })).rejects.toMatchObject({ data: { code: 'LETTER_NOT_SHORTER' } });
  });
});


describe('letter voice input and revision language', () => {
  const cvData = { personal_info: { name: 'Alex', title: 'Designer' }, experience: [], education: [], skills: [], languages: [], detectedLanguage: 'fr' };
  const run = (extra: Record<string, unknown>) => handlerOf<Record<string, unknown>, any>(generateCoverLetter)({}, { cvData, jobDescription: 'Designer', ...extra });
  it('bounds the writing sample before access is consumed', async () => {
    await expect(run({ writingSample: 'x'.repeat(2001) })).rejects.toMatchObject({ data: { code: 'INPUT_TOO_LONG' } });
    expect(mocks.verifyAccessCode).not.toHaveBeenCalled();
  });
  it('keeps an English letter English during a revision even if the CV or client says French', async () => {
    const previous = { subject: 'Product Designer', greeting: 'Dear hiring team,', body: 'I build digital products. My work connects what users need with the decisions that teams make. I would like to continue this work with your product team.', closing: 'Kind regards,' };
    mocks.chatJSONSchema.mockReset().mockImplementation(async (_prompt, schema) => schema.parse({ subject: '', greeting: '', body: 'I design', closing: '' }));
    const result = await run({ operation: 'rephrase', language: 'fr', previous, selection: { field: 'body', start: 0, end: 7 }, writingSample: 'Je préfère les phrases simples.' });
    expect(result.body).toBe('I design' + previous.body.slice(7));
    expect(mocks.chatJSONSchema.mock.calls.at(-1)?.[0]).toContain('ENGLISH OUTPUT ONLY');
    expect(mocks.chatJSONSchema).toHaveBeenCalledTimes(1);
  });
});
