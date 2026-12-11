import { test, expect, type Page } from '@playwright/test';
import { MOCK_CV, MOCK_JOB_DESCRIPTION } from './fixtures/mock-cv';
import { answerAIActions, watchAICalls, expectNoAICalls, requirementsOf } from './fixtures/hermetic';

interface GuestSeed {
  baseCv?: unknown;
  draft?: unknown;
  savedCvs?: unknown[];
}

/** Guest session without access code, on the dashboard. */
async function openGuestDashboard(page: Page, seed: GuestSeed = {}) {
  await page.goto('/');
  await page.evaluate(({ baseCv, draft, savedCvs }) => {
    sessionStorage.setItem('guest_access', 'true');
    localStorage.removeItem('calibre_access_code');
    const put = (key: string, value: unknown) =>
      value ? localStorage.setItem(key, JSON.stringify(value)) : localStorage.removeItem(key);
    put('guest_base_cv', baseCv);
    put('guest_last_optimized', draft);
    put('guest_cvs', savedCvs);
  }, { baseCv: seed.baseCv ?? null, draft: seed.draft ?? null, savedCvs: seed.savedCvs ?? null });
  await page.goto('/dashboard');
  await expect(page.getByText('1. Votre CV')).toBeVisible({ timeout: 15_000 });
}

test.describe('Tableau de bord (mode invité)', () => {
  let calls: string[] = [];
  test.beforeEach(({ page }) => { calls = watchAICalls(page); });
  test.afterEach(() => { expectNoAICalls(calls); });

  test('écran unique : ni en-tête ni pied de page de l\'accueil, statut invité affiché', async ({ page }) => {
    await openGuestDashboard(page);
    await expect(page.getByText(/L'IA au service de votre carrière/)).toHaveCount(0);
    await expect(page.getByText('Mode invité', { exact: true })).toBeVisible();
    await expect(page.getByRole('button', { name: 'Quitter le mode invité' })).toBeVisible();
  });

  test('sans code, une action IA ouvre la demande de code au lieu de partir', async ({ page }) => {
    await openGuestDashboard(page);
    await page.getByLabel('Depuis une URL').fill('https://example.com/offre');
    // Exact : la zone de dépôt est elle aussi un bouton nommé « Importer un CV… »
    await page.getByRole('button', { name: 'Importer', exact: true }).click();

    const dialog = page.getByRole('dialog', { name: 'Accès aux fonctionnalités IA' });
    await expect(dialog).toBeVisible();
    await expect(dialog.getByLabel("Code d'accès")).toBeFocused();
    await page.keyboard.press('Escape');
    await expect(dialog).toBeHidden();
  });

  test('un fichier qui n\'est pas un PDF est refusé avec un message, sans extraction', async ({ page }) => {
    await openGuestDashboard(page);
    await page.locator('input[type="file"]').first().setInputFiles({
      name: 'cv.docx',
      mimeType: 'application/vnd.openxmlformats-officedocument.wordprocessingml.document',
      buffer: Buffer.from('not a pdf'),
    });
    await expect(page.getByRole('alert')).toContainText('Fichier refusé');
    await expect(page.getByRole('dialog')).toHaveCount(0);
  });

  test('un vrai PDF déposé est lu par pdf.js dans le navigateur, worker compris, sans appel IA', async ({ page }) => {
    await openGuestDashboard(page);
    await page.evaluate(() => localStorage.setItem('calibre_access_code', 'E2E'));
    // One page painting « Hello, world! »: too little text, so the read ends on the scanned-PDF message.
    // A pdf.js that fails to load its worker or to free the document shows the generic error instead.
    await page.locator('input[type="file"]').first().setInputFiles({
      name: 'cv.pdf',
      mimeType: 'application/pdf',
      buffer: Buffer.from(
        'JVBERi0xLjcKCjEgMCBvYmogICUgZW50cnkgcG9pbnQKPDwKICAvVHlwZSAvQ2F0YWxvZwogIC9QYWdlcyAyIDAgUgo+PgplbmRvYmoKCjIgMCBvYmoKPDwKICAvVHlwZSAvUGFnZXMKICAvTWVkaWFCb3ggWyAwIDAgMjAwIDIwMCBdCiAgL0NvdW50IDEKICAvS2lkcyBbIDMgMCBSIF0KPj4KZW5kb2JqCgozIDAgb2JqCjw8CiAgL1R5cGUgL1BhZ2UKICAvUGFyZW50IDIgMCBSCiAgL1Jlc291cmNlcyA8PAogICAgL0ZvbnQgPDwKICAgICAgL0YxIDQgMCBSIAogICAgPj4KICA+PgogIC9Db250ZW50cyA1IDAgUgo+PgplbmRvYmoKCjQgMCBvYmoKPDwKICAvVHlwZSAvRm9udAogIC9TdWJ0eXBlIC9UeXBlMQogIC9CYXNlRm9udCAvVGltZXMtUm9tYW4KPj4KZW5kb2JqCgo1IDAgb2JqICAlIHBhZ2UgY29udGVudAo8PAogIC9MZW5ndGggNDQKPj4Kc3RyZWFtCkJUCjcwIDUwIFRECi9GMSAxMiBUZgooSGVsbG8sIHdvcmxkISkgVGoKRVQKZW5kc3RyZWFtCmVuZG9iagoKeHJlZgowIDYKMDAwMDAwMDAwMCA2NTUzNSBmIAowMDAwMDAwMDEwIDAwMDAwIG4gCjAwMDAwMDAwNzkgMDAwMDAgbiAKMDAwMDAwMDE3MyAwMDAwMCBuIAowMDAwMDAwMzAxIDAwMDAwIG4gCjAwMDAwMDAzODAgMDAwMDAgbiAKdHJhaWxlcgo8PAogIC9TaXplIDYKICAvUm9vdCAxIDAgUgo+PgpzdGFydHhyZWYKNDkyCiUlRU9G',
        'base64',
      ),
    });
    await expect(page.getByRole('alert')).toContainText('image scannée', { timeout: 15_000 });
  });

  test('Créer un CV vide confirme le remplacement du brouillon puis ouvre l\'éditeur sur le CV vide', async ({ page }) => {
    await openGuestDashboard(page, { draft: MOCK_CV });
    page.once('dialog', (confirm) => confirm.accept());
    await page.getByRole('button', { name: /Créer un CV vide/i }).click();

    await expect(page).toHaveURL(/\/editor/);
    const draft = await page.evaluate(() => JSON.parse(localStorage.getItem('guest_last_optimized')!));
    expect(draft.experience).toEqual([]);
  });

  test('supprimer un CV passe par une vraie boîte de dialogue, fermable avec Échap', async ({ page }) => {
    await openGuestDashboard(page, {
      savedCvs: [{ ...MOCK_CV, _id: 'guest_1', createdAt: new Date().toISOString() }],
    });
    await page.getByRole('button', { name: 'Mes CV', exact: true }).click();

    const trash = page.getByRole('button', { name: /Supprimer le CV/ });
    await trash.focus();
    await expect(trash).toBeVisible();
    await trash.click();

    const dialog = page.getByRole('dialog', { name: 'Supprimer ce CV ?' });
    await expect(dialog).toBeVisible();
    await page.keyboard.press('Escape');
    await expect(dialog).toBeHidden();

    await trash.click();
    await dialog.getByRole('button', { name: 'Supprimer', exact: true }).click();
    await expect(page.getByText('Aucun CV sauvegardé pour le moment.')).toBeVisible();
  });
});

// Arbitrage of 2026-10-07: the CV is written from A to Z with no question asked,
// and the score is read in the editor, on the CV as it prints
test.describe("Tableau de bord : le CV s'écrit d'un trait", () => {
  const LABELS = ['Figma', 'Kubernetes', 'Storybook'];

  const tailoredCV = (args: any) => ({
    // As the server: written in the language chosen, else the offer's (French here)
    cv: { ...args.baseData, detectedLanguage: args.language ?? 'fr' },
    requirements: args.requirements,
    report: { score: 100, points: { covered: 9, total: 9 }, checks: [], requirements: [] },
  });

  test("le CV s'écrit sans aucune question, puis l'éditeur s'ouvre sur l'onglet ATS", async ({ page }) => {
    const tailored: any[] = [];
    const calls = await answerAIActions(page, {
      extractJobRequirements: () => ({ requirements: requirementsOf(LABELS) }),
      tailorCV: (args) => { tailored.push(args); return tailoredCV(args); },
      translateCV: (args) => { translated.push(args.targetLanguage); return { ...args.cvData, detectedLanguage: args.targetLanguage }; },
    });
    const translated: string[] = [];
    await openGuestDashboard(page, { baseCv: MOCK_CV });
    await page.evaluate(() => localStorage.setItem('calibre_access_code', 'CODE-E2E'));
    // No offer yet: the CV's language
    await expect(page.getByText("Détectée d'après votre CV")).toBeVisible();
    await page.getByPlaceholder("Collez l'offre d'emploi ici...").fill(MOCK_JOB_DESCRIPTION);
    // The language is detected from the offer, then the user's choice holds, an edit of the offer included
    await expect(page.getByText("Détectée d'après l'offre")).toBeVisible();
    await expect(page.getByRole('button', { name: 'Français', exact: true })).toHaveAttribute('aria-pressed', 'true');
    await page.getByRole('button', { name: 'English', exact: true }).click();
    await expect(page.getByText('Choisie par vous')).toBeVisible();
    await page.getByPlaceholder("Collez l'offre d'emploi ici...").fill(`${MOCK_JOB_DESCRIPTION} Poste à Paris.`);
    await expect(page.getByRole('button', { name: 'English', exact: true })).toHaveAttribute('aria-pressed', 'true');
    await page.getByRole('button', { name: 'Optimiser mon CV pour cette offre' }).click();

    await expect(page).toHaveURL(/\/editor/);
    await expect(page.getByRole('tab', { name: 'ATS', exact: true })).toHaveAttribute('aria-selected', 'true');
    expect(tailored).toHaveLength(1);
    expect(tailored[0].language).toBe('en');
    // The editor opens in the language chosen, the cache built around it
    await expect(page.getByRole('button', { name: 'English', exact: true })).toHaveAttribute('aria-pressed', 'true');
    expect(translated).toContain('fr');
    expect(tailored[0].requirements.map((r: any) => r.label)).toEqual(LABELS);
    expect(tailored[0]).not.toHaveProperty('proofs');
    // The tailored CV into the other language, and the imported one into the generated language: one generation
    expect(calls.answered).toEqual(['extractJobRequirements', 'tailorCV', 'translateCV', 'translateCV']);
    expect(calls.forwarded).toEqual([]);
  });

  // No offer yet: the CV's own language, read from its text
  test("sans offre, la langue est celle du CV importé", async ({ page }) => {
    const englishCv = {
      ...MOCK_CV,
      detectedLanguage: undefined,
      personal_info: { ...MOCK_CV.personal_info, summary: 'Senior UX designer with ten years of experience in design systems and user research for B2B SaaS products.' },
      experience: MOCK_CV.experience.map(exp => ({ ...exp, intro: 'Led the design team and the product roadmap.', description: ['Designed the onboarding flow for the mobile app', 'Shipped the design system with the engineering team'] })),
    };
    await openGuestDashboard(page, { baseCv: englishCv });
    await expect(page.getByText("Détectée d'après votre CV")).toBeVisible();
    await expect(page.getByRole('button', { name: 'English', exact: true })).toHaveAttribute('aria-pressed', 'true');
  });

  // An imported offer is another offer: its language is detected again; "Auto" goes back too
  test("une offre importée relance la détection de la langue, « Auto » aussi", async ({ page }) => {
    const ENGLISH_OFFER = 'Senior Product Designer. You will lead our design system and work with engineers on a B2B SaaS product for teams.';
    const calls = await answerAIActions(page, { extractJobDescriptionFromURL: () => ENGLISH_OFFER });
    await openGuestDashboard(page, { baseCv: MOCK_CV });
    await page.evaluate(() => localStorage.setItem('calibre_access_code', 'CODE-E2E'));
    await page.getByPlaceholder("Collez l'offre d'emploi ici...").fill(MOCK_JOB_DESCRIPTION);
    await page.getByRole('button', { name: 'English', exact: true }).click();
    await page.getByRole('button', { name: 'Revenir à la langue détectée' }).click();
    await expect(page.getByText("Détectée d'après l'offre")).toBeVisible();
    await expect(page.getByRole('button', { name: 'Français', exact: true })).toHaveAttribute('aria-pressed', 'true');

    await page.getByRole('button', { name: 'Français', exact: true }).click();
    await page.getByPlaceholder('https://linkedin.com/jobs/...').fill('https://example.com/offre');
    await page.getByRole('button', { name: 'Importer' }).click();
    await expect(page.getByPlaceholder("Collez l'offre d'emploi ici...")).toHaveValue(ENGLISH_OFFER);
    await expect(page.getByText("Détectée d'après l'offre")).toBeVisible();
    await expect(page.getByRole('button', { name: 'English', exact: true })).toHaveAttribute('aria-pressed', 'true');
    expect(calls.forwarded).toEqual([]);
  });

  test("une génération qui échoue le dit et rend l'offre, sans question", async ({ page }) => {
    let attempts = 0;
    const calls = await answerAIActions(page, {
      extractJobRequirements: () => ({ requirements: requirementsOf(LABELS) }),
      tailorCV: () => { attempts += 1; throw new Error('Server Error'); },
    });
    await openGuestDashboard(page, { baseCv: MOCK_CV });
    await page.evaluate(() => localStorage.setItem('calibre_access_code', 'CODE-E2E'));
    await page.getByPlaceholder("Collez l'offre d'emploi ici...").fill(MOCK_JOB_DESCRIPTION);
    await page.getByRole('button', { name: 'Optimiser mon CV pour cette offre' }).click();

    await expect(page.getByRole('alert')).toBeVisible();
    await expect(page).toHaveURL(/\/dashboard/);
    await expect(page.getByRole('button', { name: 'Optimiser mon CV pour cette offre' })).toBeEnabled();
    expect(attempts).toBe(1);
    expect(calls.forwarded).toEqual([]);
  });
});

test('les qualifications non établies sont annoncées pendant la création, avant de livrer le CV', async ({ page }) => {
  const requirement = { id: 'doctorat', label: 'Doctorat', variants: ['PhD'], kind: 'education', importance: 'required', quote: 'Doctorat en physique' };
  let finish: (() => void) | undefined;
  const calls = await answerAIActions(page, {
    extractJobRequirements: () => ({ requirements: [requirement] }),
    tailorCV: () => new Promise(resolve => { finish = () => resolve({ cv: MOCK_CV, language: 'fr', requirements: [requirement], report: {} }); }),
    translateCV: args => args.cvData,
  });
  await openGuestDashboard(page, { baseCv: MOCK_CV });
  await page.evaluate(() => localStorage.setItem('calibre_access_code', 'CODE-E2E'));
  await page.getByPlaceholder("Collez l'offre d'emploi ici...").fill('Nous cherchons une personne avec un Doctorat en physique pour notre équipe de recherche.');
  await page.getByRole('button', { name: 'Optimiser mon CV pour cette offre' }).click();
  await expect(page.getByRole('status').filter({ hasText: /qualification.*Doctorat/ })).toBeVisible();
  await expect(page).toHaveURL(/dashboard/); finish!();
  await expect(page).toHaveURL(/editor/); expect(calls.forwarded).toEqual([]);
});
