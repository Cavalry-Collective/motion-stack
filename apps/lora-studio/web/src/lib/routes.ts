/**
 * THE ROUTE REGISTRY — the single route→URL surface (apps/lora-studio/web/CLAUDE.md "URL
 * routing"). This module names every screen, holds its URL template, and builds every
 * parameterized href; `src/router.tsx` mounts a component against each name and gets
 * its path from here. Never write a path string anywhere else.
 *
 * Screen names are the mockup names verbatim (design/README.md inventory), so a
 * screen, its mockup and its URL cross-reference through this file.
 * `scripts/check-routes.mjs` fails CI if the two sides drift.
 */

/** Screen name → URL template (`:id` marks a dynamic segment). */
const SCREEN_PATHS = {
  login: "/login",
  // First-time setup: only while the studio has no password.
  setup: "/setup",
  workflows: "/workflows",
  settings: "/settings",
  // The studio root resolves to the stage the LoRA has reached.
  wizard: "/w/:id",
  // A new LoRA starts on Subject before it exists; static, so it outranks `/w/:id/*`.
  "new-lora": "/w/new/subject",
  // The four studio stages. Each is one screen.
  "studio-subject": "/w/:id/subject",
  "studio-dataset": "/w/:id/dataset",
  "studio-train": "/w/:id/train",
  "studio-test": "/w/:id/test",
  "studio-publish": "/w/:id/publish",
  // The wizard's per-step addresses. They no longer render screens of their own: each
  // redirects to its stage with the step in `?step=`, so old links and every
  // `routes.wizardStep` call still land on the right board.
  "wizard-start": "/w/:id/start",
  "wizard-model": "/w/:id/model",
  "wizard-source": "/w/:id/source",
  "wizard-references": "/w/:id/references",
  "wizard-plan": "/w/:id/plan",
  "wizard-review": "/w/:id/review",
  "wizard-upload": "/w/:id/upload",
  "wizard-captions": "/w/:id/captions",
  "wizard-trigger": "/w/:id/trigger",
  "wizard-targets": "/w/:id/targets",
  "wizard-preview": "/w/:id/preview",
  "wizard-deliver": "/w/:id/deliver",
} as const;

export type ScreenName = keyof typeof SCREEN_PATHS;

export function screenPath(screen: ScreenName): string {
  return SCREEN_PATHS[screen];
}

/** The wizard's URL segments, in order. */
export const WIZARD_SEGMENTS = [
  "start",
  "model",
  "source",
  "references",
  "plan",
  "review",
  "upload",
  "captions",
  "trigger",
  "targets",
  "preview",
  "deliver",
] as const;

export type WizardSegment = (typeof WIZARD_SEGMENTS)[number];

/** The studio's five stages, in order. Review is keyed `test`, because `review` is already a Dataset step. */
export const STUDIO_STAGES = ["subject", "dataset", "train", "test", "publish"] as const;

export type StudioStage = (typeof STUDIO_STAGES)[number];

const STAGE_SCREEN = {
  subject: "/w/:id/subject",
  dataset: "/w/:id/dataset",
  train: "/w/:id/train",
  test: "/w/:id/test",
  publish: "/w/:id/publish",
} as const satisfies Record<StudioStage, string>;

/** Which step inside a stage is showing; shareable, so it lives in the URL. */
export const STUDIO_STEP_PARAM = "step";

/** Query parameter carrying the URL to return to after signing in. */
export const RETURN_TO_PARAM = "next";

/**
 * Settings is one screen with sections rather than separate routes — the sections
 * share a single draft and one Save, so they cannot be separate pages. Which one is
 * showing still belongs in the URL, because a link, a refresh and the back button are
 * all expected to preserve it (apps/lora-studio/web/CLAUDE.md "Shareable state lives in the
 * URL").
 */
/** Functional groups — each step of the product owns its config (prompt + knobs). */
export const SETTINGS_SECTIONS = [
  "generate",
  "coverage-axes",
  "captions",
  "listing",
  "training",
  "connections",
  "checkpoints",
  "workers",
  "appearance",
  "access",
] as const;

export type SettingsSection = (typeof SETTINGS_SECTIONS)[number];

export const SETTINGS_SECTION_PARAM = "section";

/** The LoRA type and training family tabs inside a section, kept in the URL so a link,
 * a refresh or Back lands on the same tab. */
export const SETTINGS_TYPE_PARAM = "type";
export const SETTINGS_FAMILY_PARAM = "family";

/** The Connections tab to open, so a Connect link lands on the key it asks for. */
export const SETTINGS_PLATFORM_PARAM = "platform";

/** The studio page that sent the user to Settings, offered as a link back. */
export const SETTINGS_FROM_PARAM = "from";

export const DEFAULT_SETTINGS_SECTION: SettingsSection = "generate";

/** Legacy section query values → current names (old bookmarks keep working). */
const LEGACY_SETTINGS_SECTIONS: Record<string, SettingsSection> = {
  plan: "generate",
  trigger: "generate",
  prompts: "generate",
  axes: "coverage-axes",
  defaults: "coverage-axes",
  expand: "coverage-axes",
  tokens: "connections",
  password: "access",
};

/** An unknown or absent `?section=` falls back rather than erroring — a stale link is
 * not a broken screen. */
export function settingsSectionFrom(candidate: string | null | undefined): SettingsSection {
  if (!candidate) return DEFAULT_SETTINGS_SECTION;
  if ((SETTINGS_SECTIONS as readonly string[]).includes(candidate)) {
    return candidate as SettingsSection;
  }
  return LEGACY_SETTINGS_SECTIONS[candidate] ?? DEFAULT_SETTINGS_SECTION;
}

export const routes = {
  login: (returnTo?: string) =>
    returnTo && returnTo !== SCREEN_PATHS.login
      ? `${SCREEN_PATHS.login}?${RETURN_TO_PARAM}=${encodeURIComponent(returnTo)}`
      : SCREEN_PATHS.login,
  setup: () => SCREEN_PATHS.setup,
  workflows: () => SCREEN_PATHS.workflows,
  settings: (
    section?: SettingsSection,
    tabs: { type?: string; family?: string; platform?: string; from?: string } = {},
  ) => {
    const params = new URLSearchParams();
    if (section && section !== DEFAULT_SETTINGS_SECTION) params.set(SETTINGS_SECTION_PARAM, section);
    if (tabs.type) params.set(SETTINGS_TYPE_PARAM, tabs.type);
    if (tabs.family) params.set(SETTINGS_FAMILY_PARAM, tabs.family);
    if (tabs.platform) params.set(SETTINGS_PLATFORM_PARAM, tabs.platform);
    if (tabs.from) params.set(SETTINGS_FROM_PARAM, tabs.from);
    const query = params.toString();
    return query ? `${SCREEN_PATHS.settings}?${query}` : SCREEN_PATHS.settings;
  },
  wizard: (workflowId: string) => `/w/${encodeURIComponent(workflowId)}`,
  wizardStep: (workflowId: string, segment: WizardSegment) =>
    `/w/${encodeURIComponent(workflowId)}/${segment}`,
  newLora: () => SCREEN_PATHS["new-lora"],
  studioStage: (workflowId: string, stage: StudioStage, params: { step?: WizardSegment } = {}) => {
    const path = STAGE_SCREEN[stage].replace(":id", encodeURIComponent(workflowId));
    return params.step ? `${path}?${STUDIO_STEP_PARAM}=${params.step}` : path;
  },
};

/**
 * Resolves the `?next=` a login visit carried. Only a same-origin path is honoured —
 * an absolute URL in the query would turn the sign-in redirect into an open redirect.
 */
export function safeReturnTo(candidate: string | undefined): string {
  if (!candidate) return routes.workflows();
  // A backslash counts as a slash in browsers, so "/\\evil.example" is another origin.
  if (!candidate.startsWith("/") || candidate.startsWith("//") || candidate.includes("\\")) return routes.workflows();
  if (candidate.startsWith(SCREEN_PATHS.login) || candidate.startsWith(SCREEN_PATHS.setup)) return routes.workflows();
  return candidate;
}

/**
 * Reads a studio stage address back into its LoRA and stage. Anything else, including
 * an absolute URL, is null, so a `?from=` can only ever link back into the studio.
 */
export function studioStageFrom(path: string | null | undefined): { workflowId: string; stage: StudioStage } | null {
  const match = /^\/w\/([\w-]+)\/([a-z]+)$/.exec(path ?? "");
  if (!match || match[1] === "new" || !(STUDIO_STAGES as readonly string[]).includes(match[2])) return null;
  return { workflowId: match[1], stage: match[2] as StudioStage };
}

/** Maps an API `current_step` onto the wizard segment that renders it. */
export function segmentForWorkflowStep(step: string): WizardSegment {
  // Workflows that reached the retired Runs step render on Targets, which now shows
  // each target's training status (apps/lora-studio/db/migrations retire_workflow_step_runs).
  if (step === "runs") return "targets";
  return (WIZARD_SEGMENTS as readonly string[]).includes(step)
    ? (step as WizardSegment)
    : "start";
}
