<!-- GSD:project-start source:PROJECT.md -->
## Project

**Calibre : CV Builder avec IA**

Application web de création et d'optimisation de CV propulsée par l'IA (Claude, unique provider depuis le 2026-08-16). Calibre permet d'importer un CV LinkedIn ou PDF, de l'éditer avec le template une colonne Elegant, et de l'adapter à une offre d'emploi. Le score ATS mesure la part des exigences de l'offre que le CV écrit, et l'adaptation s'écrit d'un trait, sans question au candidat : chaque exigence est traitée, les pratiques démontrées sont mises en valeur et les compétences non établies sont explicitement des objectifs de transfert vers le poste, jamais une maîtrise ou un usage passé inventé (arbitrage du 2026-11-15 qui précise celui du 2026-10-07). Diplôme, certification, langue, années, intitulés des expériences, chiffres et noms restent ceux du CV source. Le titre du profil (en-tête et nom du PDF) est l'intitulé de l'offre : il dit le poste visé, pas un poste occupé (arbitrage du 2026-10-21, `GuardContext.offerTitle`).

**Core Value:** Les CV générés par Calibre doivent passer les filtres ATS avec le meilleur score possible tout en restant visuellement professionnels : un CV non lu par un ATS est un CV perdu.

### Constraints

- **Tech stack**: React 19 + Vite + Convex + Clerk, stack existante, pas de migration
- **Un seul template** depuis le 2026-11-06 : Elegant (`TEMPLATE_E`). Minimal (C) a été retiré avec tout le choix de modèle, parce que son titre de profil s'imprimait en `tracking-[0.3em]` : au delà de 0,1em, Chrome écrit un espace entre chaque lettre et aucun ATS ne lit le mot. `DesignSettings.presentation` propose Chronologie, Classique et Épuré dans ce moteur unique ; `e2e/pdf-legibility.spec.ts` lit les six vrais PDF des trois présentations en FR/EN
- **L'aperçu s'édite** (arbitrage du 2026-11-06) : chaque texte du CV ouvre un champ sur lui-même (`EditableText`, écriture par `lib/in-place-edit.ts`, jamais dans le texte rendu), validé au clic ailleurs ou par Entrée, annulé par Échap, annulable par Ctrl+Z (`useInPlaceEditing`, 20 niveaux). Un champ vide affiche en gris ce qui est attendu, masqué du PDF (`data-preview-only`, retiré par `serializeCV`). Les champs texte de la sidebar restent **le temps de tester**, ils partiront. Ce que le code peut corriger sans inventer l'est au chargement (`lib/auto-corrections.ts` : intitulés abrégés écrits en entier, catégories de compétences en double fusionnées)
- **IA Provider**: Claude, seul provider depuis le 2026-08-16 (`claude-sonnet-5-5` en `default`, `claude-haiku-5-5` en `fast` depuis le 2026-12-02 ; `claude-sonnet-4-5` a été retiré par Anthropic le 2026-11-30 alors qu'il était écrit en dur). **Source unique des modèles : `AI_MODELS` + `modelFor()` dans `convex/_ai/providers.ts`**, remplaçables sans déploiement par `npx convex env set ANTHROPIC_MODEL_DEFAULT <id>` et `ANTHROPIC_MODEL_FAST`. `default` écrit ce qu'une personne lit (CV adapté, lettre) ; `fast` lit, extrait, traduit et corrige, jamais un texte écrit de zéro. Claude 5 : aucun `temperature` (400), réflexion active par défaut (lire le bloc `text`, pas le premier bloc), `output_config.effort: "low"`, `stop_reason: "refusal"` remonté en `AI_REFUSED`. Gemini a été retiré sur mesure : quota gratuit journalier épuisé après quelques dizaines d'appels, puis 60 à 840 ms d'aller-retour perdu avant chaque bascule, et 4,4× plus lent que Claude quand il répondait (médiane 8 167 ms contre 1 847 ms sur 128 mesures). `maxRetries: 0` sur le SDK : la boucle `withRetry` de `convex/_ai/chat.ts` a le contrôle exclusif. **Un second provider, s'il revient un jour, se place APRÈS Claude** : `withRetry` ne réessaie que le dernier de la liste, donc le mettre devant retirerait son retry à Claude.
- **Performance**: Le score basique doit être calculé en temps réel sans lag perceptible
- **Simplicité**: Ne pas ajouter de complexité ; fusionner et simplifier les fichiers existants
- **Ordre du texte dans le PDF**: Chrome écrit le texte du PDF dans l'**ordre de peinture**, pas dans celui du document. Une boîte `position: relative`/`absolute` ou `opacity` est peinte après tous ses frères dans le flux, et son texte sort donc à la fin. Un ATS lisant le texte dans l'ordre attribuait les puces au mauvais employeur (mesuré le 2026-09-16). Règle : aucun élément **porteur de texte** d'un template n'est positionné ni transparent (une couleur, jamais `opacity`) ; chaque bloc de page est son propre contexte d'empilement (`relative z-0` dans `PaginatedCV.tsx`). Garde : `e2e/pdf-legibility.spec.ts` extrait le texte du vrai téléchargement avec `pdfjs-dist/legacy` pour Elegant en deux polices
- **Ligatures PDF** : `PDF_TEXT_STYLE` dans `pdf-styles.ts` désactive liga/clig dans le PDF et les aperçus mesurés. Sur Chromium Linux serverless, « vérifie » sortait en items « véri », « fi », « e » ; conserver la règle et les assertions de mots entiers des tests PDF réels.
- **PDF Export**: endpoint serverless Puppeteer (`api/generate-pdf.ts`, same-origin + rate limit + requêtes réseau interceptées) en chemin principal ; `window.print()` via iframe cachée en secours et pour la prévisualisation. CSS d'impression canonique : `src/features/editor/lib/pdf-styles.ts`, importée par l'API (ne pas la dupliquer). En dev, le plugin `apiDevServer` de `vite.config.ts` sert les fonctions `api/*.ts` (Vite ne répond qu'aux GET sinon, et le POST tombait en 404 → repli silencieux sur l'impression)
- **Tri auto sur N pages**: `src/features/editor/lib/fit-to-pages.ts` (pur) + `useFitToPages` (boucle pilotée par les mesures DOM réelles). Cible = `designSettings.pageLimit` (défaut 2), transmise à `tailorCV`. Le score de pertinence ordonne les dégradations, il ne fixe jamais un niveau absolu. Paliers (arbitrage du 2026-09-17) : le tiers le plus pertinent et tout poste en cours daté gardent leur détail pendant que les autres descendent jusqu'à compact, puis ce tiers passe en normal, les autres sont masqués, et ce tiers descend en dernier ; la dernière mention d'une exigence requise passe avant les paliers. La sauvegarde auto est suspendue pendant le tri, et le tri s'arrête seul sans mesure pendant 10 s
- **Nombre de pages mesuré**: `usePaginationFit` ne rend `stablePageCount` que pour les blocs exacts mesurés (`stableFor`). Un bloc d'expérience porte le rang de l'expérience parmi les **visibles** : masquer un rôle renomme les suivants, donc un changement d'estimation (`contentKey`) repart de zéro (`carryOver`, `lib/pagination/reconcile.ts`)
- **Import LinkedIn**: `src/lib/linkedin-parser.ts` est pur (`profileFromTokens`, testé sur des tokens) ; la lecture pdf.js est dans `src/lib/pdf-text-extract.ts`. Tout le texte de l'export est gardé : paragraphes regroupés par écart vertical, puce continuée sur la ligne ou la page suivante, premier paragraphe en intro
- **Portfolio**: `PersonalInfo.portfolio_url` / `portfolio_label` / `portfolio_anon_url` sont génériques et open source. La sélection de version selon l'offre (`rankPortfolioVariants` : l'intitulé de l'offre décide d'abord, son mot-clé le plus long gagnant, puis le nombre de termes, un pluriel compté une fois ; le panneau Portfolio affiche les termes trouvés) vient de `VITE_PORTFOLIO_VARIANTS` (JSON d'env, absent du dépôt, à tenir identique en local et sur Vercel) : sans la variable, aucune UI n'apparaît. Une variante porte un bloc `en` optionnel (`url`, `anonUrl`, `label`) : le CV stocke le lien par défaut dans les deux langues, et `portfolioIn` (seul propriétaire, appelé par `getContactEntries`) imprime la version de la langue du CV, anonyme comprise
<!-- GSD:project-end -->

<!-- GSD:stack-start source:codebase/STACK.md -->
## Technology Stack

## Languages
- TypeScript ~5.8.2 - Full codebase (frontend + backend)
- JavaScript - Legacy config files (`convex/auth.config.js`)
- JSX/TSX - React component files
- CSS - Tailwind CSS styling
## Runtime
- Node.js (via npm, implicit version from `.node-version` or nvmrc)
- npm (lockfile: `package-lock.json` expected but not verified)
## Frameworks
- React 19.2.4 - UI framework
- React Router DOM 7.14.0 - Client-side routing (`src/App.tsx`)
- Convex 1.34.1 - Backend as a service (BaaS) with built-in database
- Vitest 4.1.2 - Unit/integration test runner (`convex/_ai/__tests__/`)
- Playwright 1.59.1 - E2E test runner (`e2e/`: smoke, ATS panel, lettre, tri auto + portfolio, mode guest)
- Vite 6.2.0 - Dev server and build tool
- @vitejs/plugin-react 5.0.4 - React fast refresh
- @tailwindcss/vite 4.2.2 - Tailwind CSS integration (v4)
- TypeScript 5.8.2 - Type checking (`npm run lint`)
- tsx 4.21.0 - TypeScript execution (dev dependency)
## Key Dependencies
- `@clerk/clerk-react` 5.61.4 - Authentication provider
- `convex/react` 1.34.1 - Convex client SDK (auto-subscriptions)
- `convex/react-clerk` 1.34.1 - Convex + Clerk integration layer
- `@anthropic-ai/sdk` - Claude, unique provider IA (Messages API, streaming)
- `pdfjs-dist` 6.5.438 - Client-side PDF text extraction (the document is freed through its loading task, `withPDF`)
- `docx` 9.6.1 - Word document (.docx) generation for exports
- `file-saver` 2.0.5 - Browser file download API wrapper
- `lucide-react` 1.7.0 - Icon library (Linkedin, delete icons, etc.)
- `motion` 12.38.0 - Animation library (likely for page transitions)
- `clsx` 2.1.1 - Conditional class name utility
- `tailwind-merge` 3.5.0 - Merge Tailwind CSS classes
- `tailwindcss` 4.2.2 - CSS framework (dev dependency)
- `autoprefixer` 10.4.27 - PostCSS vendor prefixing
- `react-dropzone` 15.0.0 - Drag-and-drop file upload
- `@types/node` 25.5.2 - TypeScript types for Node.js APIs
## Configuration
- Variables defined in `.env.example`:
- TypeScript config: `tsconfig.json`
- Vite config: `vite.config.ts`
- Vercel: `vercel.json` with custom build command
- Output: `dist/` (from `npm run build`)
- Clean: `npm run clean` (removes `dist/`)
## Platform Requirements
- Node.js (version not pinned in visible files)
- npm (or yarn/pnpm with package-lock.json)
- Vercel (deployment platform configured in `vercel.json`)
- Convex backend hosting (configured via `convex.json`)
<!-- GSD:stack-end -->

<!-- GSD:conventions-start source:CONVENTIONS.md -->
## Conventions

## Naming Patterns
- PascalCase for React components: `Button.tsx`, `ErrorBoundary.tsx`, `EditorPage.tsx`
- camelCase for utility/hook files: `useAutoZoom.ts`, `useAccessCode.ts`, `linkedin-parser.ts`
- index.ts for barrel exports: `src/shared/ui/index.ts`, `src/shared/hooks/index.ts`, `src/shared/types/index.ts`
- camelCase for all function/hook definitions: `useAutoZoom()`, `condenseOneStep()`, `formatDateShort()`, `computeATSReport()`
- Function names are descriptive and indicate purpose: `getVisibleBullets()`, `shouldShowKPI()`, `isHidden()`, `condenseOneStep()`
- camelCase for all variables and constants: `zoom`, `cvData`, `designSettings`, `requirements`, `expandedSection`
- UPPERCASE for constant values that are truly immutable: `CV_WIDTH_PX`, `PADDING`, `STORAGE_KEY`, `TEMPLATES`
- Ref variables suffixed with `.current`: `cvRef`, `previewContainerRef`, `dataLoaded`, `hasAutoAssigned`
- PascalCase for all type/interface names: `CVData`, `DesignSettings`, `Experience`, `PersonalInfo`, `ExperienceDisplayMode`
- Discriminated union types using `type`: `type ExperienceDisplayMode = 'hidden' | 'compact' | 'normal' | 'extended'`
- Props interfaces named `Props` in components: `interface Props extends ButtonHTMLAttributes<HTMLButtonElement>`
## Code Style
- No explicit linter configured (ESLint/Prettier not in package.json)
- TypeScript `--noEmit` for type checking (run via `npm run lint`), twice: the root `tsconfig.json` excludes `api/`, which has its own `api/tsconfig.json`
- Type annotations on function parameters and return values
- Explicit type extends for HTML element props: `forwardRef<HTMLButtonElement, Props>`, `InputHTMLAttributes<HTMLInputElement>`
- Run `npm run lint` (four links: `tsc --noEmit`, `tsc --noEmit -p api`, the anti-vibe scan, the file-naming scan) to check types; never `tsc --noEmit` alone, it skips the serverless functions. The Vercel `buildCommand` runs it first, so a type error or a new vibe-coded tell blocks the deploy (Convex included)
- `scripts/anti-vibe-scan.mjs` is a byte-identical copy of the shared scanner `~/.claude/skills/anti-vibe/scan.mjs` (the owner). Vercel has no `~/.claude`: a lint that reads the home directory failed every deploy from `fd43234` to `5bf5d2b` (2026-09-23). After changing the skill, `cp` it back here; `diff` shows any drift
- No console.log in production code except for errors in catch blocks or critical boundaries
- console.error usage examples: `console.error('Error optimizing CV:', error)`, `console.error('[ErrorBoundary]', error, info.componentStack)`
## Import Organization
- `@/*` resolves to project root (configured in `tsconfig.json`)
- Relative paths used within same feature: `../lib/cn`, `../shared/hooks`
- Absolute imports with `@/` used for cross-feature: `import { cn } from '@/src/shared/lib/cn'` (though relative also acceptable)
## Error Handling
- Try-catch blocks with console.error logging inside catch blocks
- User-facing error notifications via `notify({ message: '...', type: 'error' })`
- Error message context included: `console.error('Error optimizing CV:', error)`
- ErrorBoundary wrapper in main.tsx for React component crashes
- Fallback messages in French (app language): `'Une erreur est survenue'`, `'Erreur lors de l\'optimisation du CV'`
## Logging
- `console.error()` for exceptions: used in try-catch blocks and error boundaries
- `console.warn()` for non-critical issues: `console.warn('VITE_CONVEX_URL is not defined')`
- Prefix patterns for clarity: `'[ErrorBoundary]'`, `'[Calibre] LinkedIn parser failed'`
- Error details always logged with context
## Comments
- Complex algorithm explanation: `src/features/editor/lib/autoFit.ts` includes detailed comments explaining condensation strategy
- Function purpose (JSDoc style): Functions include inline comments explaining parameters
- Section dividers using em-dash pattern: `// ─── Date formatting ───`, `// ─── Skills display modes ───`
- JSDoc comments on public functions explaining behavior
- Example from `autoFit.ts`:
- Inline comments explain non-obvious logic but avoid restating code
- Example from `scoring.ts`:
## Function Design
- Example: `useAutoZoom()` = 39 lines (including return statement)
- Example: `useAccessCode()` = 30 lines
- Larger orchestrator functions acceptable in pages: `EditorPage.tsx` is the editor's wiring, under its 400-line limit
- Use destructuring for props: `function Button({ variant = 'primary', size = 'md', loading, ...props }, ref)`
- Default values provided: `size = 'md'`, `className?: string`, `loading?: boolean`
- No positional boolean parameters; use objects for multiple flags
- Functions return new objects instead of mutating: `return { ...exp, displayMode: nextMode }` (immutable pattern)
- Null returned when operation can't be performed: `return null` for `condenseOneStep()` when nothing can condense
- Boolean functions use clear names: `isHidden()`, `isCompact()`, `shouldShowKPI()` not `hasHidden()` or `checkHidden()`
- As const for object returns to freeze returned values: `return { zoom, setZoom, isAutoZoom, setIsAutoZoom } as const`
## Module Design
- Named exports for utilities: `export function cn(...)`, `export function useAutoZoom(...)`
- Default export for pages/feature components: `export default function EditorPage()`
- Barrel exports in index files collect related exports: `export { cn } from './cn'; export { useAccessCode } from './useAccessCode'`
- `src/shared/ui/index.ts` - exports all UI atoms
- `src/shared/hooks/index.ts` - exports all shared hooks
- `src/shared/types/index.ts` - exports all types and DEFAULT_DESIGN/EMPTY_CV constants
- `src/features/editor/hooks/index.ts` - exports editor-specific hooks
- `src/features/editor/components/index.ts` - exports editor components
- `src/features/editor/templates/index.ts` - exports CV templates
## State Management Patterns
- Used for local UI state (activeTab, expandedSection, isExporting)
- Example: `const [zoom, setZoom] = useState(85)`
- Default initialization: `const [isAutoZoom, setIsAutoZoom] = useState(enabled)`
- Used to track one-time operations: `const dataLoaded = useRef(false)`
- Used to hold DOM references: `const cvRef = useRef<HTMLDivElement>(null)`
- Pattern for preventing multiple initializations:
## Component Patterns
- `Button.tsx` uses `variantStyles` and `sizeStyles` Record objects
- `display-modes.ts` exports mode arrays with metadata: `{ value: 'hidden', label: 'Masqué', icon: '⊘', color: '#9ca3af' }`
<!-- GSD:conventions-end -->

<!-- GSD:architecture-start source:ARCHITECTURE.md -->
## Architecture

## Pattern Overview
- Politique ATS versionnée : `src/features/editor/lib/ats-rules.ts` porte versions, sources primaires et limites. Avant une évolution ATS ou de prompt, lire la procédure « Fiabilité ATS et évolution des règles » de `README.md`, ajouter le cas au corpus puis exécuter `npm run test:ats`. Une page surveillée ne modifie jamais directement les règles.
- Score : niveaux CECR explicites comparés ; années limitées aux expériences qui mentionnent le domaine demandé ; équivalences et conditions incertaines restent à vérifier. Les conditions de formulaire (`screening`) sont hors points. Une présence ne prouve pas une durée continue d'utilisation.
- Provenance : `CVData.generation` garde l'offre, les exigences, les versions, le modèle et les ajouts libres ; `confirmedRequirements` garde les confirmations liées au critère exact. Aucun de ces champs ne part dans les prompts (`cvArgument`) ou dans l'export. Le cache privé d'extraction et ses baux vivent dans `convex/ats.ts`, la collecte officielle dans `_ai/atsWatch.ts`, les cadences dans `crons.ts`.
- Lettre intégrée (2026-11-15) : `CoverLetterWorkspace` remplace le tiroir dans l’éditeur. Une offre commune au CV et à la lettre, brouillons par compte/CV/offre, sauvegarde temporisée avec statut et reprise depuis Mes CV. `cover-letter-drafts.ts` porte les helpers extraits du hook ; les 20 versions annulables sont persistées. Rédaction, raccourcissement et reformulation passent par `generateCoverLetter`, avec bornes, contrôle de sortie et application de la sélection côté serveur. Aucun appel IA à l’ouverture. Les anciens contrats publics restent compatibles avec les onglets ouverts, sans extraction payante. Procédure et limites dans README.md, section Lettre et candidature.
- Export : le PDF téléchargé est relu (taille réelle, texte, champs essentiels, ordre des postes). Un échec de validation ne déclenche aucun repli silencieux. L'impression explicite reste non vérifiée. L'éditeur regroupe PDF/Word/impression dans l'en-tête ; le score permanent ouvre le bilan ATS facultatif, Mise en page porte offre et budget de pages. Une nouvelle adaptation finalisée ouvre Contenu.
- Client-side reactive state management via Convex hooks (useQuery, useMutation, useAction)
- Feature-based organization with co-located components, hooks, and utilities
- Template-based CV rendering with memoization optimization
- Backend authentication via Clerk + Convex identity validation
- Intégration IA derrière une abstraction provider (`convex/_ai/providers.ts`) : un seul vendeur aujourd'hui, Claude
- Accès aux actions IA : un compte connecté OU un code d'accès valide (`convex/_ai/auth.ts`), sans interrupteur d'environnement
- Erreurs lisibles par l'utilisateur : toujours `userError()` (`convex/_shared/errors.ts`), jamais `new Error` (message masqué par Convex en production)
- ATS : le score ne compte que ce que l'offre demande vraiment (2026-11-06) : `normalizeJobRequirements` a une liste d'arrêt en code sur ce que l'offre énonce sans rien demander (contrat, avantages, processus), garde au plus une exigence `title` dont la citation doit parler du poste, déduplique par recouvrement de variantes et borne un libellé à cinq mots. « Pas une exigence » (`CVData.notRequirements`) retire le poids du dénominateur, là où « Je ne l'ai pas » (`dismissedRequirements`) le garde et retire le texte. Les exigences **requises** sont publiées à part du pourcentage (`ATSReport.required`). `matchPhrase` lit un nom technique quel que soit son séparateur (React.js / React, CI/CD / CICD, full-stack / full stack) et refuse un nom court dans un mot composé (Go dans go-to-market, R dans R&D)
- ATS : exigences d'offre (`JobRequirement`, extraites par `extractRequirements` dans `convex/_ai/tailor.ts`, citation vérifiée dans l'offre, libellé = premier terme que la citation écrit, variantes dans les deux langues, cache client `job-requirements-cache.ts` (clé `job_requirements_cache_v2`) avec une seule analyse en cours par offre) ; score = `computeATSReport` (`src/features/editor/lib/keyword-analysis.ts`), le même côté client et serveur ; pas de score sans exigences
- Adaptation d'un trait (arbitrage du 2026-10-07) : le tableau de bord (`useOfferTailoring`) lit l'offre puis appelle `tailorCV` une fois, sans question, et ouvre Contenu quand le bilan de complétude est présent, avec le score ATS accessible dans l’en-tête. La langue du CV se choisit avant la génération (`LanguageSelector`, `src/shared/ui`, dans `JobOfferPanel` : pré-réglé sur la langue détectée de l'offre, celle du CV tant que l'offre est trop courte ; un choix tient quand on tape l'offre, une offre importée relance la détection, « Auto » y revient) ; la lettre de motivation suit la langue du CV (`getCVLanguage` côté client ; côté serveur, sans `language`, les indications du CV puis son texte), pas celle de l'offre ; `getCVLanguage` lit le texte d'un CV sans indication au lieu de supposer le français ; envoyée en `language`, elle passe devant la détection (`TailorInput.language`, et `TailorResult.language` dit la langue écrite). `tailorCV` (`convex/_ai/tailor.ts`) traite toute exigence `isWrittenFreely` (`keyword-analysis.ts` : compétence, outil, méthode, domaine, savoir-être) ; sans preuve, son terme devient un objectif de transfert explicite, jamais une maîtrise ou un usage passé revendiqué. La garde vérité en code (`convex/_ai/truthGuard.ts`, nombres lus par `convex/_ai/numbers.ts`) retire encore : un diplôme, une certification, une langue, des années ou un intitulé que le CV source ne prouve pas (citation de mots du CV partageant un radical **propre à l'exigence**, `provenByQuote`) ; tout nombre que la source ne donne pas ; dans une phrase qui écrit une exigence non prouvée, tout nom (client, marque) que ni la source ni les libellés d'exigences ne donnent (`free.said` ; l'offre n'en est pas une source : son entreprise et ses clients ne sont pas ceux du candidat) ; et toute exigence non prouvée écrite dans un poste, une étiquette d'entreprise ou un nom de catégorie (des faits, `inventsFact`). Coordonnées, entreprises, dates et lieux sont remis depuis la source (`withSourceContacts`, `normalizers.ts`) ; `tailorCV` remet toujours les lieux de la source (un modèle qui lit l'offre déplacerait le candidat dans sa ville) ; `translateCV` garde le lieu traduit seulement si la source en donne un, et une réponse qui change le nombre d'expériences est rejetée puis relancée. Une catégorie de compétences que l'IA ajoute et que la garde renomme prend la clé `other`, imprimée dans la langue du CV. Au plus 2 réparations (`prompts/distribute.ts`) avant 240 s, le résumé passe dans la mesure, après la garde : gardé s'il fait au moins 2 phrases et 30 mots, sinon celui de la source s'il en dit plus dans la même langue, sinon vide (la section disparaît ; `withSubstantialSummary`). Une ligne `[tailorCV]` par adaptation dans les journaux (prouvées par le CV, écrites librement, score avant et après la garde, réparations, résumé gardé ou masqué)
- Éditeur sans IA après la génération (arbitrage du 2026-10-07) : le user ne relance jamais une génération. Retirés : « Adapter le CV à l'offre », la preuve « J'ai cette compétence » (`proveRequirement`, `prove.ts`) et la détection des tags d'entreprise (`enrichExperienceMeta`). Restent la lettre de motivation, l'analyse de l'offre quand elle change (le score en dépend) et la traduction de secours quand le cache manque. Deux versions par bloc : à la génération, `attachBilingualCache(cv, translate, code, baseCV)` pose, dans chaque langue, le texte adapté et le texte importé (`withVersions`, `src/features/editor/lib/cv-versions.ts` : résumé, titre, intro + puces de chaque expérience, appariées par place) ; le CV importé est traduit une fois dans l'autre langue, dans la même génération. L'onglet Contenu choisit en dur (`VersionSelect`, sur l'atome `Select`) ; un texte tapé à la main est gardé comme troisième version (`edited`) avant qu'une autre ne le remplace. « Je ne l'ai pas » (sur une exigence couverte qu'une génération écrit librement : « Retirer ») ajoute l'exigence entière (id, libellé, variantes, type) à `CVData.dismissedRequirements`, persistée avec le CV : le CV s'imprime sans elle sur tout appareil, sans dépendre du cache d'analyse de l'offre (`cvsRecordOf` pour la table `cvs`, gardé par la traduction paresseuse) ; le CV imprimé, mesuré, exporté et lu par la lettre est `withoutDismissed(cvData)` (`dismissed-requirements.ts`, calculé dans `EditorPage`) : phrases, puces, intro, KPI et compétences qui l'écrivent sont laissés de côté (la version importée ne remplit qu'un texte que l'écartée vide entièrement : ce qui reste d'un texte reste), titre, postes, étiquettes, diplômes et langues restent (des faits), et seule une écartée d'un type écrit librement (liste autorisée `isWrittenFreely`) retire du texte. L'onglet ATS liste toutes les écartées que le CV garde, avec leur libellé et « Remettre », quelle que soit l'offre affichée. Les textes de l'utilisateur restent, « Remettre » les rend. Validateur Convex unique : `dismissedRequirementValidator` (`convex/schema.ts`, types tirés de `REQUIREMENT_KINDS`) ; `dismissedOf` lit et enregistre seulement les entrées de cette forme. Le tri auto et les pastilles de pertinence lisent les exigences non écartées (`claimedRequirements`) et mesurent le CV imprimé ; le tri ne reporte que les `displayMode` sur `cvData`, par place, jamais les textes imprimés. La traduction de secours (cache absent, génération dont la traduction a échoué) fait un seul appel sur le CV tel qu'il s'affiche, et la nouvelle langue n'offre pas de choix de version (arbitrage du 2026-10-07). Un choix adaptée / d'origine vaut pour les deux langues (`withVersionChosen` : le même bloc dans la langue en cache, une expérience retrouvée par la clé de ses versions, posée à la génération) ; un texte tapé reste propre à sa langue, et un bloc que l'autre langue affiche tapé n'est pas touché. La coupe d'un titre long à son premier segment (`normalizeTitle`) ne vaut qu'à l'import d'un PDF (`extractCVDataFromPDF`) : `normalizeCVData` garde le titre entier. Aucun prompt ne lit les versions ni les écartées (`cvArgument` les retire, et la borne de taille mesure ce CV-là)
- E2E tests: `e2e/smoke.spec.ts` (pages publiques), `e2e/ats-panel.spec.ts` (ATS panel, écarts, retrait d'une exigence couverte, bascule de version), `e2e/cover-letter.spec.ts`, `e2e/fit-to-pages.spec.ts` (tri auto + lien portfolio), `e2e/dashboard.spec.ts` (dont l'écriture d'un trait sans question), `e2e/pdf-legibility.spec.ts` (texte du PDF réel, Elegant en deux polices) : tous en mode guest
- E2E et appels payants : `seedGuestSession` réchauffe les caches pour qu'aucune action ne parte, `watchAICalls`/`expectNoAICalls` le prouvent. Un flux qui finit par un appel payant (génération du tableau de bord) passe par `answerAIActions` (route la WebSocket Convex et répond à la place du serveur) ; un socket routé est invisible à `watchAICalls`, donc le fixture rend `answered`/`forwarded` et **`forwarded` doit rester vide**
- `e2e/capture-pdf.spec.ts` n'est pas une régression : il écrit le PDF réellement produit sur disque pour inspection humaine, et ne tourne que si `CAPTURE_PDF=<chemin>` est défini
- Display mode system for content optimization (experience and skills visibility control)
- Noms de langue : imprimés dans la langue du CV (`localizeLanguageName`, `LANGUAGE_NAMES` dans `formatting.ts`), par les templates, l'export Word, le score et la garde
- Anonymization toggle: client-side only, masks personal info at render time without touching Convex data (`src/shared/lib/anonymize.ts`); the city stays (arbitrage of 2026-10-07)
## Layers
- Purpose: Render UI, handle user interactions, manage local UI state
- Location: `src/features/`, `src/pages/`, `src/shared/ui/`
- Contains: Page components, feature components, UI atoms
- Depends on: React Router, Clerk auth context, Convex hooks, shared types/utilities
- Used by: React DOM via entry point `src/main.tsx`
- Purpose: Fetch, cache, and mutate server state; sync client state with server
- Location: `convex/` (backend), React components via hooks
- Contains: Query resolvers (cvs.listMyCVs), mutations (cvs.createMyCV), actions (ai.tailorCV)
- Depends on: Clerk identity for auth, Convex database schema
- Used by: All components via `useQuery()`, `useMutation()`, `useAction()` from convex/react
- Purpose: Verify user identity and enforce access control
- Location: `src/features/auth/`, Clerk SDK, Convex identity context
- Contains: ProtectedRoute HOC, SyncUser component, access code verification
- Depends on: Clerk for credential management, Convex auth context for backend
- Used by: App.tsx routing, protected features
- Purpose: Compute visibility/rendering of CV sections based on job match and page constraints
- Location: `src/features/editor/lib/` (scoring.ts, display-modes.ts)
- Contains: Requirement coverage (ATS report), relevance ordering, fit-to-pages condensing, date formatting
- Depends on: CV data types, job description
- Used by: EditorPage, blockRenderers
- Purpose: Render CV content in different visual layouts
- Location: `src/features/editor/templates/blockRenderers/` (templateC/E, A and B removed 2026-09-15), shared utilities in `src/features/editor/templates/TemplateParts.tsx`
- Contains: Per-block renderers per template, consumed by PaginatedCV (block-based pagination). Monolithic Template components and CVRenderer removed 2026-08-07 (commit 86d4cab)
- Depends on: Design settings, display mode computations, CV data structure
- Used by: EditorPage preview rendering, PDF export
- Purpose: Shared functions, type definitions, UI utilities
- Location: `src/shared/` (types, hooks, lib, ui), `src/lib/`
- Contains: Type definitions (CVData, DesignSettings), hooks (useAccessCode, useAutoZoom), export functions (pdf-export.ts)
- Depends on: React, third-party libraries (pdfjs, docx)
- Used by: All layers
## Data Flow
- **Server state:** Persisted in Convex (cvs, users, coverLetters tables)
- **Client state:** React useState in EditorPage (cvData, designSettings, selectedTemplate, UI flags)
- **Auth state:** Clerk useAuth + Convex identity + sessionStorage flag for guest access
- **Session state:** localStorage for guest-mode CV data (`guest_last_optimized`)
- **Sync mechanism:** Convex hooks auto-sync when mutations complete, triggering component re-renders
## Key Abstractions
- Purpose: Single source of truth for all CV information (content + design + visibility)
- Examples: `src/shared/types/index.ts`, `convex/schema.ts` cvs table
- Pattern: Immutable updates via spread operator (never mutate CVData directly)
- Purpose: Control visibility of experience/skill sections without deletion
- Examples: `ExperienceDisplayMode` ('hidden' | 'compact' | 'normal' | 'extended')
- Pattern: Stored on each Experience object, computed by display-modes.ts functions
- Purpose: Encapsulate CV visual appearance (colors, fonts, layout, page limit)
- Examples: `DesignSettings` in types, persisted on cvData.design
- Pattern: Passed to template components as prop, uses Tailwind dynamic color classes
- Purpose: Registry pattern for dynamic template selection
- Examples: `getBlockRenderers()` in `src/features/editor/templates/blockRenderers/index.ts`, `TEMPLATE_LAYOUTS` in `src/features/editor/lib/pagination/template-layouts.ts`
- Pattern: templateId resolves to a BlockRendererMap (per-block renderers) + a TemplateLayout (dimensions), consumed by PaginatedCV/allocatePages
- Purpose: Isoler le choix du modèle du code appelant
- Examples: `getProviders()` in `convex/_ai/providers.ts` returns the provider list (un seul depuis 2026-08-16)
- Pattern: un seul vendeur, SDK Anthropic natif ; chat.ts ne branche plus sur un protocole
## Entry Points
- Location: `src/main.tsx`
- Triggers: User visits app URL
- Responsibilities: Bootstrap React app, initialize Clerk + Convex providers, set up global error boundary
- Location: `src/App.tsx`
- Triggers: Route navigation
- Responsibilities: Route requests to pages, apply ProtectedRoute wrapper, code-split lazy load pages
- Location: `src/pages/EditorPage.tsx`
- Triggers: User navigates to `/editor/:id?`
- Responsibilities: Load CV from Convex or localStorage, manage editing UI (tabs, sidebar), coordinate AI actions
- Location: `src/pages/DashboardPage.tsx`
- Triggers: User navigates to `/dashboard`
- Responsibilities: List saved CVs, upload PDF, call AI to generate initial CV structure
## Error Handling
- **Auth checks:** Every Convex mutation/query checks `ctx.auth.getUserIdentity()` and throws "Unauthenticated"
- **Access control:** CVs/coverLetters queries verify userId matches identity.subject before returning
- **Form validation:** Input fields validate on change (Button disables if required fields empty)
- **AI responses:** JSON parsing wrapped in try-catch with fallback error messages in French
- **PDF export:** iframe creation wrapped with document checks; print dialog handles user cancellation
- **Global boundary:** `src/shared/ui/ErrorBoundary.tsx` catches React rendering errors
## Cross-Cutting Concerns
- Zod-style validators used in Convex schema (v.object, v.array, v.any for flexible AI output)
- Client-side validation on form inputs (min length, email format via HTML5)
- Clerk provider wraps app in main.tsx
- useAuth hook checks isSignedIn + isLoaded before rendering protected content
- sessionStorage flag for guest access mode (temporary CVs in localStorage)
- Templates use memoized display mode computations
- useOverflowDetection debounces resize checks to avoid excessive recalculations
- Vite code-splitting for lazy-loaded pages (HomePage, EditorPage, etc.)
- Anonymization toggle (`isAnonymous` state in EditorPage): `usePaginationFit` always receives real `cvData` for layout stability; `pageAssignments` are post-processed to replace header block data with masked `PersonalInfo`: keeps title and location, hides name/email/phone/linkedin/github/website/photo
<!-- GSD:architecture-end -->


Rédaction lettre : `LETTER_WRITING_POLICY` dans `convex/_ai/prompts/coverLetter.ts` versionne les principes Humanizer adaptés FR/EN, amont épinglé et attribution MIT dans README. Aucun chargement distant ni appel supplémentaire. `writingSample` facultatif (2 000 caractères) guide le style uniquement ; les révisions conservent la langue de la lettre existante. En-tête partagé monté dans EditorPage avant panneau/document ; mode CV/Lettre dans `?document=letter`, historique et rechargement conservés. Les CTA ont des emplacements stables testés à 375/768/1440 px.

ATS 2026-11-15.2 : rapprochement source/puce adaptée validé au même poste pour chaque exigence, certification détenue distincte d’une pratique connexe, connaissance de norme = compétence. Score dans l’en-tête et onglet ATS. Le tri s’arrête avant de perdre une exigence requise, des années nécessaires ou une preuve connexe. Langues : alias FR/EN en code, CECR/natif/examens distincts, niveaux inclus dans le texte PDF contrôlé. `completeSkillCoverage` mutualise la finalisation de génération et des traductions ; `appendSkill` possède l’insertion/catégorisation. Trois présentations une colonne (`DesignSettings.presentation`) dans le renderer Elegant existant, six PDF FR/EN en régression. Décision Atelier ATS du 2026-11-15 étendue.


Arbitrage utilisateur confirmé le 2026-11-15 : les compétences non justifiées sont des objectifs de transfert nommés dans le profil. `GuardContext.free.objectivesOnly` les refuse comme faits d'expérience et compétences détenues ; la finalisation ajoute la formulation future après la garde. `objectiveRequirementIds` les distingue des critères acquis et des ajouts des anciennes générations. Une ancienne ligne d'objectifs ne prouve jamais une maîtrise lors d'une nouvelle adaptation. Retirer un objectif conserve les autres, Word et PDF gardent le paragraphe prospectif.

Candidature nommée et années lisibles (2026-11-19) : l'analyse de l'offre renvoie aussi `company` (vérifié mot pour mot dans l'offre par `companyNamed`, extraction `2026-11-19`), porté par le cache serveur `atsAnalyses.company`, le cache navigateur et `CVData.generation.company` ; `companyOfOffer` le sert à la carte Mes CV, à l'en-tête de l'éditeur, au champ Entreprise de la lettre et au nom des fichiers PDF/Word, jamais au texte du CV ni à un prompt. Les années d'expérience viennent des dates du CV, arrondies à l'entier inférieur (`experience-years.ts` possède le libellé) : ligne sous l'intitulé du profil dans l'aperçu, le PDF et le Word, et première phrase du résumé à la génération et aux traductions, jamais deux fois, rien sous deux ans ni sans date lisible. `namesStated` coupe le possessif et la contraction anglaise, sans quoi la garde refusait toute lettre en anglais. La ligne est éditable dans l’aperçu (`EditTarget` `experienceYears` → `personal_info.experience_years`, champ `USER_OWNED_PERSONAL_FIELDS`) : absente, elle suit les dates ; chaîne vide, elle quitte CV, PDF et Word et ne laisse qu’un repère `data-preview-only`. `experienceYearsIn` / `experienceYearsHeadline` sont les seuls propriétaires du texte.

## Graphify

`graphify-out/graph.json` and `graphify-out/GRAPH_REPORT.md` are committed so every clone can query the code graph (never `manifest.json`: machine paths and dates). They are kept current by vigie (`vigie graphe`, the same implementation in every repo, devDependency `vigie`): the versioned hooks (`scripts/hooks/`, enabled by `npm install` through `prepare`) rebuild in the background after a commit that touches code (`post-commit`), and `pre-push` runs `vigie graphe --pre-push`: stale = a code file changed after the last commit of `graph.json`; it rebuilds from the last commit (a `git worktree`, nothing uncommitted enters the graph), commits the graph only, then blocks that push once (run `git push` again). Manual: `npx vigie graphe` (check), `npx vigie graphe --construire` (rebuild). Needs the pinned `pip install graphifyy==0.9.129`; without it (or with another version) the hook only warns.
