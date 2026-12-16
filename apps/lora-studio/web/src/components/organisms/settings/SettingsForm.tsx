import { Eye, EyeOff, X } from "lucide-react";
import { useCallback, useEffect, useId, useRef, useState } from "react";
import type { ReactNode } from "react";

import { Badge } from "@/components/atoms/Badge";
import { Button } from "@/components/atoms/Button";
import { Card } from "@/components/atoms/Card";
import { Checkbox } from "@/components/atoms/Checkbox";
import { ConfirmationTick, confirmationClassName } from "@/components/atoms/ConfirmationTick";
import { ErrorText } from "@/components/atoms/ErrorText";
import { HelpText } from "@/components/atoms/HelpText";
import { Input } from "@/components/atoms/Input";
import { Select } from "@/components/atoms/Select";
import { SkeletonLine } from "@/components/atoms/Skeleton";
import { Textarea } from "@/components/atoms/Textarea";
import { ActionBar } from "@/components/molecules/ActionBar";
import { ActionError } from "@/components/molecules/ActionError";
import { DataTable, TableBody, TableCell, TableHeaderCell } from "@/components/molecules/DataTable";
import { useConfirm } from "@/components/molecules/ConfirmDialog";
import { ErrorState } from "@/components/molecules/ErrorState";
import { Field } from "@/components/molecules/Field";
import { SectionHead } from "@/components/molecules/SectionHead";
import { SegmentedControl } from "@/components/molecules/SegmentedControl";
import { SkeletonGroup } from "@/components/molecules/SkeletonGroup";
import { TabBar } from "@/components/molecules/TabBar";
import { ValuePillsEditor } from "@/components/molecules/ValuePillsEditor";
import { NewPasswordFields } from "@/components/organisms/auth/NewPasswordFields";
import { RailLayout } from "@/components/templates/RailLayout";
import { cn } from "@/lib/cn";
import { newPasswordErrors } from "@/lib/password-rules";
import { errorCorrelationId, errorMessage } from "@/lib/error-message";
import { Link, useLeaveGuard, useRouter, useSearchParams } from "@/lib/navigation";
import {
  SETTINGS_FAMILY_PARAM,
  SETTINGS_FROM_PARAM,
  SETTINGS_PLATFORM_PARAM,
  SETTINGS_SECTION_PARAM,
  SETTINGS_TYPE_PARAM,
  routes,
  settingsSectionFrom,
} from "@/lib/routes";
import type { SettingsSection } from "@/lib/routes";
import { useResource } from "@/lib/use-resource";
import { ApiError } from "@/services/api-error";
import { EDIT_MODELS, GEMINI_MODELS, isEditModel } from "@/services/dataset";
import type { EditModel } from "@/services/dataset";
import {
  EFFECTIVE_DEFAULTS,
  changePassword,
  getSettings,
  testToken,
  updateSettings,
} from "@/services/settings";
import { PLANNER_PROVIDERS } from "@/services/settings";
import type { EndpointName, Settings, TokenName } from "@/services/settings";
import { OPTIMIZERS, PRECISIONS, SCHEDULERS } from "@/services/training";
import { WORKFLOW_TYPES } from "@/services/workflows";
import type { WorkflowType } from "@/services/workflows";
import { type Locale, formatList, setLocale, t, useLocale } from "@/i18n";
import type { MessageKey } from "@/i18n";
import { type ThemePreference, setThemePreference, useThemePreference } from "@/lib/theme";

import { builtinAxesCatalog } from "../wizard/plan-model";
import { SettingsNav, sectionLabel } from "./SettingsNav";
import { CheckpointsSection } from "./CheckpointsSection";
import { TwoFactorSection } from "./TwoFactorSection";
import { WorkersSection } from "./WorkersSection";
import {
  COVERAGE_AXES_TYPES,
  TRAINING_CHOICE_KEYS,
  TRAINING_FAMILIES,
  TRAINING_NUMERIC_KEYS,
  TRAINING_AUTO_KEYS,
  TRAINING_PARAM_BOUNDS,
  buildSettingsPatch,
  captionPromptKey,
  captionTypePromptKey,
  dirtySectionsIn,
  emptyEndpointsDraft,
  emptyTokensDraft,
  emptyTrainingParamsDrafts,
  fieldErrorVisible,
  isSettingsDirty,
  keepEditsMadeDuringSave,
  namelessAxes,
  plannerTypePromptKey,
  recommendedPrompt,
  recommendedTrainingParamsDraft,
  resetAxesCatalogType,
  settingsDraftFrom,
  settingsFamilyFrom,
  settingsTypeFrom,
  tokenTestFailure,
  tokenTestOutcome,
  trainingFieldsFromDetails,
  trainingParamErrors,
  triggerPromptKey,
} from "./settings-model";
import type {
  DefaultsDraft,
  FieldFocus,
  PromptsDraft,
  SettingsDraft,
  TokenTestOutcome,
  TrainingFamily,
  TrainingNumericKey,
  TrainingParamError,
  TrainingParamsDraft,
} from "./settings-model";

/** Nothing can be dirty before the settings have loaded, so the rail has no markers. */
const NO_DIRTY_SECTIONS: ReadonlySet<SettingsSection> = new Set();

/**
 * Each section's own heading — the one this file renders as that section's first
 * `SectionHead`. Which section is showing comes from the URL, so the heading is known
 * before the settings request goes out and the loading state can draw it rather than
 * stand a grey bar where a title belongs. Keep in step with the section blocks below;
 * they are the source of these strings.
 */
const SECTION_TITLE_KEY: Record<SettingsSection, MessageKey> = {
  generate: "settings.generate_title",
  "coverage-axes": "settings.axes_title",
  captions: "settings.captions_title",
  listing: "settings.listing_title",
  training: "settings.training_title",
  connections: "settings.connections_title",
  checkpoints: "checkpoints.title",
  workers: "workers.title",
  appearance: "settings.appearance_title",
  access: "settings.password_title",
};

/** Sections that act at once rather than through the page's Cancel/Save. */
const IMMEDIATE_SECTIONS: ReadonlySet<SettingsSection> = new Set(["checkpoints", "workers", "appearance", "access"]);

const EMPTY_DEFAULTS_DRAFT: DefaultsDraft = {
  edit_model: "",
  save_every: "",
  planner_provider: "",
  planner_model: "",
  tensorart_probe_model: "",
  axes_catalog: builtinAxesCatalog(),
  trigger_word_prompt: "",
  planner_prompt: "",
  trigger_word_prompt_sdxl: "",
  trigger_word_prompt_flux: "",
  trigger_word_prompt_krea: "",
  planner_prompt_sdxl: "",
  planner_prompt_flux: "",
  planner_prompt_krea: "",
  planner_type_character: "",
  planner_type_clothing: "",
  planner_type_expression: "",
  planner_type_pose: "",
  planner_type_camera_angle: "",
  planner_type_object: "",
  planner_type_location: "",
  caption_prompt_sdxl: "",
  caption_prompt_flux: "",
  caption_prompt_krea: "",
  caption_prompt_character: "",
  caption_prompt_clothing: "",
  caption_prompt_expression: "",
  caption_prompt_pose: "",
  caption_prompt_camera_angle: "",
  caption_prompt_object: "",
  caption_prompt_location: "",
  listing_prompt: "",
  training_params: emptyTrainingParamsDrafts(),
};

const FAMILY_LABEL_KEY: Record<TrainingFamily, MessageKey> = {
  sdxl: "settings.family_sdxl",
  flux: "settings.family_flux",
  krea: "settings.family_krea",
};

const TYPE_LABEL_KEY: Record<WorkflowType, MessageKey> = {
  character: "type.character",
  clothing: "type.clothing",
  expression: "type.expression",
  pose: "type.pose",
  camera_angle: "type.camera_angle",
  object: "type.object",
  location: "type.location",
};

const THEME_VALUES: readonly ThemePreference[] = ["auto", "light", "dark"];

const THEME_LABEL_KEY: Record<ThemePreference, MessageKey> = {
  auto: "chrome.theme_auto",
  light: "chrome.theme_light",
  dark: "chrome.theme_dark",
};

const LANGUAGE_LABEL_KEY: Record<Locale, MessageKey> = {
  en: "chrome.language_en",
  cn: "chrome.language_cn",
};

const CONNECTION_PLATFORMS = ["runpod", "grok", "gemini", "civitai", "tensorart"] as const;
type ConnectionPlatform = (typeof CONNECTION_PLATFORMS)[number];

/** The key each Connections tab holds. */
const PLATFORM_TOKEN: Record<ConnectionPlatform, TokenName> = {
  runpod: "runpod",
  grok: "xai",
  gemini: "gemini",
  civitai: "civitai",
  tensorart: "tensorart",
};

const TOKEN_LABEL_KEY: Record<TokenName, MessageKey> = {
  runpod: "settings.token_runpod",
  civitai: "settings.token_civitai",
  tensorart: "settings.token_tensorart",
  gemini: "settings.token_gemini",
  xai: "settings.token_xai",
};

const ENDPOINT_LABEL_KEY: Record<EndpointName, MessageKey> = {
  qwen_edit: "settings.endpoint_qwen_edit",
  lora_train: "settings.endpoint_lora_train",
  preview: "settings.endpoint_preview",
};

// Literal keys, not `settings.edit_model_${model}`: the i18n parity check greps for
// each key, so a computed key reads as dead copy and fails CI.
const EDIT_MODEL_LABEL_KEY: Record<EditModel, MessageKey> = {
  "qwen-image-edit-2511-fp8": "settings.edit_model_qwen_image_edit_2511_fp8",
  "qwen-image-edit-2511-int8": "settings.edit_model_qwen_image_edit_2511_int8",
  "qwen-image-edit-2511-nf4": "settings.edit_model_qwen_image_edit_2511_nf4",
  "qwen-image-edit-2511": "settings.edit_model_qwen_image_edit_2511",
  "qwen-image-edit-2511-int8-lightning-8step": "settings.edit_model_qwen_image_edit_2511_int8_lightning_8step",
  "qwen-image-edit-2511-int8-lightning-4step": "settings.edit_model_qwen_image_edit_2511_int8_lightning_4step",
  "flux-kontext-dev-int8": "settings.edit_model_flux_kontext_dev_int8",
  "flux-kontext-dev-nf4": "settings.edit_model_flux_kontext_dev_nf4",
  "flux-krea-dev-nf4": "settings.edit_model_flux_krea_dev_nf4",
};

/** The lr bound is 1e-7: written out, since "1e-7" means nothing to most readers. */
function formatBound(value: number): string {
  return value.toLocaleString("en-US", { maximumFractionDigits: 10, useGrouping: false });
}

function trainingErrorMessage(key: TrainingNumericKey, error: TrainingParamError): string {
  if (error === "over_epochs") return t("settings.training_error_save_every");
  const bounds = TRAINING_PARAM_BOUNDS[key];
  return t(bounds.integer ? "settings.training_error_whole" : "settings.training_error_number", {
    min: formatBound(bounds.min),
    max: formatBound(bounds.max),
  });
}

/** The `data-settings-field` a Save that found a problem moves focus to. */
const trainingFieldId = (family: TrainingFamily, key: TrainingNumericKey) => `training.${family}.${key}`;
const axisNameFieldId = (type: string, index: number) => `axes.${type}.${index}`;

type InvalidField = { id: string; section: SettingsSection; type?: string; family?: TrainingFamily };

const EMPTY_SETTINGS_DRAFT: SettingsDraft = {
  defaults: EMPTY_DEFAULTS_DRAFT,
  tokens: emptyTokensDraft(),
  editingTokens: new Set(),
  clearedTokens: new Set(),
  endpoints: emptyEndpointsDraft(),
};

/**
 * design/settings.html, since re-cut into sections behind a rail (review round 1
 * — as one page it read as an undifferentiated stack of config cards).
 *
 * Sections are a view split, not a state split: tokens and defaults still share one
 * draft and one Cancel/Save (settings-model.ts), because they are saved by a single
 * PATCH. The password change stays its own immediate action, so Access carries its
 * own button and no page-level Save.
 *
 * RunPod endpoint ids live under
 * Connections → RunPod, since an open-source install brings its own RunPod account and
 * needs somewhere to point it without a redeploy; what runs on them is Workers.
 */
/** A Coverage axes cell once its row stacks below sm: the row's grid spaces it instead. */
const AXIS_STACKED_CELL = "max-sm:block max-sm:border-b-0 max-sm:p-[0px]";

export function SettingsForm() {
  const searchParams = useSearchParams();
  const router = useRouter();
  const section = settingsSectionFrom(searchParams.get(SETTINGS_SECTION_PARAM));
  // The type and family tabs live in the URL, so a link or Back returns to the same tab.
  const typeParam = searchParams.get(SETTINGS_TYPE_PARAM);
  const familyParam = searchParams.get(SETTINGS_FAMILY_PARAM);
  const tabType = settingsTypeFrom(typeParam);
  const coverageType = settingsTypeFrom(typeParam, COVERAGE_AXES_TYPES);
  const tabFamily = settingsFamilyFrom(familyParam);
  // Connect on a Publish page names the site's tab and the page to return to.
  const platformParam = searchParams.get(SETTINGS_PLATFORM_PARAM);
  const fromParam = searchParams.get(SETTINGS_FROM_PARAM);
  const connectionPlatform = CONNECTION_PLATFORMS.find((platform) => platform === platformParam) ?? "runpod";
  const locale = useLocale();
  const theme = useThemePreference();
  const showTabs = (tabs: { type?: string; family?: string; platform?: string }, target: SettingsSection = section) =>
    router.replace(
      routes.settings(target, {
        type: tabs.type ?? typeParam ?? undefined,
        family: tabs.family ?? familyParam ?? undefined,
        platform: tabs.platform ?? platformParam ?? undefined,
        from: fromParam ?? undefined,
      }),
      { scroll: false },
    );
  const loadSettings = useCallback(() => getSettings(), []);
  const { status, data: loadedData, error, isRefreshing, reload } = useResource(loadSettings);
  const [settings, setSettings] = useState<Settings | null>(null);
  const panelIdBase = useId();

  const [form, setForm] = useState<SettingsDraft>(EMPTY_SETTINGS_DRAFT);
  const { defaults, tokens, editingTokens, clearedTokens, endpoints } = form;
  const [testResults, setTestResults] = useState<Partial<Record<TokenName, TokenTestOutcome>>>({});
  const [testing, setTesting] = useState<TokenName | null>(null);

  const [saving, setSaving] = useState(false);
  const [saveError, setSaveError] = useState<unknown>(null);
  // "Changes saved" stays until the next edit, which is what clears it.
  const [justSaved, setJustSaved] = useState(false);
  // Field ids (trainingFieldId / axisNameFieldId) the user has left, so their errors may
  // show; a Save press shows them all. Errors before that would shout at a half-typed value.
  const [touched, setTouched] = useState<ReadonlySet<string>>(new Set());
  const [saveAttempted, setSaveAttempted] = useState(false);
  // The field being typed in, so a left field raises no new error while it is retyped.
  const [fieldFocus, setFieldFocus] = useState<FieldFocus | null>(null);
  // Training fields a rejected save named; each clears when that field is edited.
  const [rejectedFields, setRejectedFields] = useState<ReadonlySet<string>>(new Set());
  const pendingFocus = useRef<string | null>(null);
  const contentRef = useRef<HTMLDivElement>(null);

  const [currentPassword, setCurrentPassword] = useState("");
  const [nextPassword, setNextPassword] = useState("");
  const [confirmPassword, setConfirmPassword] = useState("");
  // A Change password press shows every field's error, as a submit does.
  const [passwordSubmitted, setPasswordSubmitted] = useState(false);
  const [changingPassword, setChangingPassword] = useState(false);
  const [passwordError, setPasswordError] = useState<unknown>(null);
  // A wrong current password is said under that field; ActionError keeps every other failure.
  const [currentPasswordRejected, setCurrentPasswordRejected] = useState(false);
  const [passwordChanged, setPasswordChanged] = useState(false);
  const currentPasswordRef = useRef<HTMLInputElement>(null);
  const nextPasswordRef = useRef<HTMLInputElement>(null);
  const confirmPasswordRef = useRef<HTMLInputElement>(null);
  const { confirm } = useConfirm();

  const updateForm = (update: (current: SettingsDraft) => SettingsDraft) => {
    setForm(update);
    setJustSaved(false);
  };
  const setDefaults = (next: DefaultsDraft) => updateForm((current) => ({ ...current, defaults: next }));
  const touch = (id: string) => {
    setTouched((current) => (current.has(id) ? current : new Set(current).add(id)));
    setFieldFocus(null);
  };
  const errorVisible = (id: string, invalid: boolean) =>
    fieldErrorVisible({ id, invalid, left: touched.has(id), saveAttempted, focus: fieldFocus });
  const focusField = (id: string, invalid: boolean) =>
    setFieldFocus({
      id,
      errorShownAtFocus: fieldErrorVisible({ id, invalid, left: touched.has(id), saveAttempted, focus: null }),
    });
  // Once the value being typed turns valid, its error stays away until the field is left.
  const settleField = (id: string, invalid: boolean) => {
    if (invalid) return;
    setFieldFocus((current) => (current?.id === id && current.errorShownAtFocus ? { id, errorShownAtFocus: false } : current));
  };

  const seedFrom = useCallback((loaded: Settings) => {
    setSettings(loaded);
    setForm(settingsDraftFrom(loaded));
    setTestResults({});
    setTouched(new Set());
    setSaveAttempted(false);
    setRejectedFields(new Set());
  }, []);

  // Saving seeds directly from the PATCH response, so the drafts only re-seed when a
  // load (or reload) actually delivers a new settings object.
  useEffect(() => {
    if (loadedData) seedFrom(loadedData);
  }, [loadedData, seedFrom]);

  // A Save that found a problem switches to the section and tab holding it; the field
  // only exists once that view has rendered, so focus waits for the render.
  useEffect(() => {
    if (!pendingFocus.current) return;
    const field = contentRef.current?.querySelector<HTMLElement>(`[data-settings-field="${pendingFocus.current}"]`);
    if (field) {
      field.focus();
      pendingFocus.current = null;
    }
  });

  const draftInput = settings ? { settings, defaults, tokens, clearedTokens, endpoints } : null;
  const dirty = draftInput ? isSettingsDirty(draftInput) : false;
  const dirtySections = draftInput ? dirtySectionsIn(draftInput) : NO_DIRTY_SECTIONS;
  const unsavedBody = t("settings.leave_body", { sections: formatList([...dirtySections].map(sectionLabel)) });

  // Moving between sections and tabs keeps the one shared draft, so only leaving
  // Settings is held (useLeaveGuard).
  const leaveBlocker = useLeaveGuard(dirty);
  const askingToLeave = useRef(false);
  useEffect(() => {
    if (leaveBlocker.state !== "blocked" || askingToLeave.current) return;
    askingToLeave.current = true;
    void confirm({
      title: t("settings.leave_title"),
      body: unsavedBody,
      confirmLabel: t("settings.leave_confirm"),
      cancelLabel: t("settings.keep_editing"),
    }).then((leave) => {
      askingToLeave.current = false;
      if (leave) leaveBlocker.proceed();
      else leaveBlocker.reset();
    });
  }, [leaveBlocker, confirm, unsavedBody]);

  const themeOptions = THEME_VALUES.map((value) => ({ value, label: t(THEME_LABEL_KEY[value]) }));
  const languageOptions = (["en", "cn"] as const).map((value) => ({ value, label: t(LANGUAGE_LABEL_KEY[value]) }));

  async function handleLocaleChange(next: Locale) {
    // A language switch remounts the app (main.tsx), which would drop the draft.
    if (
      dirty &&
      !(await confirm({
        title: t("settings.language_unsaved_title"),
        body: unsavedBody,
        confirmLabel: t("settings.language_unsaved_confirm"),
        cancelLabel: t("settings.keep_editing"),
      }))
    ) {
      return;
    }
    setLocale(next);
  }

  async function handleChangePassword() {
    setPasswordChanged(false);
    setPasswordError(null);
    setCurrentPasswordRejected(false);
    setPasswordSubmitted(true);
    const errors = newPasswordErrors(nextPassword, confirmPassword);
    if (!currentPassword) return currentPasswordRef.current?.focus();
    if (errors.next) return nextPasswordRef.current?.focus();
    if (errors.confirm) return confirmPasswordRef.current?.focus();
    // Changing the password signs out every other session; the dialog says so before it happens.
    if (
      !(await confirm({
        title: t("settings.password_confirm"),
        body: t("settings.password_confirm_body"),
        confirmLabel: t("settings.change_password"),
        destructive: false,
      }))
    ) {
      return;
    }

    setChangingPassword(true);
    try {
      await changePassword({ current: currentPassword, next: nextPassword });
      setCurrentPassword("");
      setNextPassword("");
      setConfirmPassword("");
      setPasswordSubmitted(false);
      setPasswordChanged(true);
    } catch (cause) {
      if (cause instanceof ApiError && cause.code === "INVALID_PASSWORD") setCurrentPasswordRejected(true);
      else setPasswordError(cause);
    } finally {
      setChangingPassword(false);
    }
  }

  // Editing any field retires an answer about the values that were sent.
  const editPassword = (set: (value: string) => void) => (value: string) => {
    set(value);
    setPasswordChanged(false);
    setPasswordError(null);
    setCurrentPasswordRejected(false);
  };

  const currentPasswordError = currentPasswordRejected
    ? t("settings.current_password_rejected")
    : passwordSubmitted && !currentPassword
      ? t("settings.current_password_required")
      : undefined;

  /** Checkpoints, Workers, Appearance and Access act at once and need nothing from the settings request. */
  function immediateSection() {
    if (section === "checkpoints") return <CheckpointsSection />;
    if (section === "workers") return <WorkersSection />;
    if (section === "appearance") {
      return (
        <Card className="grid gap-4">
          <SectionHead as="h2" title={t("settings.appearance_title")} />
          <div className="grid gap-3 sm:grid-cols-2">
            <Field label={t("chrome.theme_label")}>
              <SegmentedControl
                className="justify-self-start"
                label={t("chrome.theme_label")}
                options={themeOptions}
                value={theme}
                onValueChange={setThemePreference}
              />
            </Field>
            <Field label={t("chrome.language_label")}>
              <SegmentedControl
                className="justify-self-start"
                label={t("chrome.language_label")}
                options={languageOptions}
                value={locale}
                onValueChange={(next) => void handleLocaleChange(next)}
              />
            </Field>
          </div>
        </Card>
      );
    }
    return (
      <div className="grid gap-4">
        <Card className="grid gap-4">
          <SectionHead as="h2" title={t("settings.password_title")} />
          <div className="grid gap-3 sm:grid-cols-2">
            <Field label={t("settings.current_password_label")} error={currentPasswordError}>
              <Input
                ref={currentPasswordRef}
                type="password"
                autoComplete="current-password"
                invalid={currentPasswordError !== undefined}
                value={currentPassword}
                onChange={(event) => editPassword(setCurrentPassword)(event.target.value)}
              />
            </Field>
            {/* Keeps Current password alone on its row; one column has no row to fill. */}
            <span className="hidden sm:block" />
            <NewPasswordFields
              next={nextPassword}
              confirm={confirmPassword}
              onNextChange={editPassword(setNextPassword)}
              onConfirmChange={editPassword(setConfirmPassword)}
              nextLabel={t("settings.next_password_label")}
              submitted={passwordSubmitted}
              nextRef={nextPasswordRef}
              confirmRef={confirmPasswordRef}
            />
          </div>

          <div className="grid justify-items-end gap-1">
            <div className="flex flex-wrap items-center justify-end gap-3">
              {passwordChanged ? (
                <Badge intent="ok" role="status" className={confirmationClassName}>
                  <ConfirmationTick className="size-(--icon-size-xs)" />
                  {t("settings.password_changed")}
                </Badge>
              ) : null}
              <Button busy={changingPassword} onClick={() => void handleChangePassword()}>
                {changingPassword ? t("settings.changing_password") : t("settings.change_password")}
              </Button>
            </div>
            {passwordError ? (
              <ActionError error={passwordError} fallbackKey="settings.password_error" align="end" />
            ) : null}
          </div>
        </Card>
        <TwoFactorSection />
      </div>
    );
  }

  // Checkpoints, Workers, Appearance and Access draw the same whether or not the settings request has
  // answered (or failed), so a late answer never remounts a control under the pointer.
  if (IMMEDIATE_SECTIONS.has(section)) {
    return (
      <RailLayout rail={<SettingsNav current={section} dirtySections={dirtySections} />}>
        <div data-settings-section>{immediateSection()}</div>
      </RailLayout>
    );
  }

  if (!settings) {
    // The section rail needs nothing from the server, so it renders while the settings
    // are in flight or after they failed, and only the section's own card waits or
    // reports the failure; the rail still reaches the sections that need no settings.
    return (
      <RailLayout rail={<SettingsNav current={section} dirtySections={NO_DIRTY_SECTIONS} />}>
        <div data-settings-section>
        {status === "error" ? (
          <ErrorState
            title={errorMessage(error, "settings.load_error")}
            correlationId={errorCorrelationId(error)}
            onRetry={reload}
            retrying={isRefreshing}
          />
        ) : (
          <Card className="grid gap-4">
            <SectionHead as="h2" title={t(SECTION_TITLE_KEY[section])} />
            <SkeletonGroup className="gap-4">
              <SkeletonLine className="h-[calc(var(--spacing-6)*2)] w-full" />
              <SkeletonLine className="h-[calc(var(--spacing-6)*1.5)] w-full" />
            </SkeletonGroup>
          </Card>
        )}
        </div>
      </RailLayout>
    );
  }

  // A fresh binding rather than reusing `settings` directly: TypeScript can't carry
  // the `!settings` narrowing above into the function declarations below (they're
  // hoisted, so control-flow analysis treats them as callable before the guard runs).
  const loadedSettings = settings;

  const trainingErrors = Object.fromEntries(
    TRAINING_FAMILIES.map((family) => [family, trainingParamErrors(defaults.training_params[family])]),
  ) as Record<TrainingFamily, ReturnType<typeof trainingParamErrors>>;
  const nameless = namelessAxes(defaults.axes_catalog);

  function invalidFields(): InvalidField[] {
    const invalid: InvalidField[] = [];
    for (const family of TRAINING_FAMILIES) {
      for (const key of TRAINING_NUMERIC_KEYS) {
        if (trainingErrors[family][key]) invalid.push({ id: trainingFieldId(family, key), section: "training", family });
      }
    }
    for (const [type, rows] of Object.entries(nameless)) {
      for (const row of rows) invalid.push({ id: axisNameFieldId(type, row), section: "coverage-axes", type });
    }
    return invalid;
  }

  /** Shows the section and tab holding `field` and moves focus to it once drawn. */
  function revealField(field: InvalidField) {
    pendingFocus.current = field.id;
    if (field.section !== section || (field.family && field.family !== tabFamily) || (field.type && field.type !== coverageType)) {
      showTabs({ type: field.type, family: field.family }, field.section);
    }
  }

  function visibleTrainingError(family: TrainingFamily, key: TrainingNumericKey): string | undefined {
    const id = trainingFieldId(family, key);
    const error = trainingErrors[family][key];
    if (error && (rejectedFields.has(id) || errorVisible(id, true))) return trainingErrorMessage(key, error);
    if (rejectedFields.has(id)) return trainingErrorMessage(key, "range");
    return undefined;
  }

  async function handleTest(name: TokenName) {
    setTesting(name);
    // The last verdict is about to be replaced; showing it beside "Testing…" says both.
    setTestResults((current) => {
      const next = { ...current };
      delete next[name];
      return next;
    });
    try {
      const result = await testToken(name);
      setTestResults((current) => ({ ...current, [name]: tokenTestOutcome(result) }));
    } catch (cause) {
      setTestResults((current) => ({ ...current, [name]: tokenTestFailure(cause) }));
    } finally {
      setTesting(null);
    }
  }

  async function handleSave() {
    setSaveAttempted(true);
    const invalid = invalidFields();
    if (invalid.length > 0) {
      // Nothing is sent: the first problem in view is shown, or else the first anywhere.
      const inView =
        invalid.find((field) => field.section === section && (field.family ?? tabFamily) === tabFamily && (field.type ?? coverageType) === coverageType) ??
        invalid.find((field) => field.section === section) ??
        invalid[0];
      revealField(inView);
      return;
    }

    setSaving(true);
    setSaveError(null);
    const sent = form;
    try {
      const patch = buildSettingsPatch({ settings: loadedSettings, defaults, tokens, clearedTokens, endpoints });
      const updated = await updateSettings(patch);
      setSettings(updated);
      setForm((current) => keepEditsMadeDuringSave(settingsDraftFrom(updated), sent, current));
      setTestResults({});
      setTouched(new Set());
      setSaveAttempted(false);
      setRejectedFields(new Set());
      setJustSaved(true);
    } catch (cause) {
      const fields = cause instanceof ApiError && cause.code === "VALIDATION_FAILED" ? trainingFieldsFromDetails(cause.details) : [];
      if (fields.length > 0) {
        setRejectedFields(new Set(fields.map(({ family, key }) => trainingFieldId(family, key))));
        revealField({ id: trainingFieldId(fields[0].family, fields[0].key), section: "training", family: fields[0].family });
      }
      // The named fields say what is wrong; the generic line is only for the rest.
      if (!(cause instanceof ApiError) || fields.length < cause.details.length || fields.length === 0) setSaveError(cause);
    } finally {
      setSaving(false);
    }
  }

  function handleCancel() {
    seedFrom(loadedSettings);
    setJustSaved(false);
    setSaveError(null);
  }

  function setTrainingParams(family: TrainingFamily, params: TrainingParamsDraft) {
    setDefaults({ ...defaults, training_params: { ...defaults.training_params, [family]: params } });
  }

  const recommendedTraining = recommendedTrainingParamsDraft(loadedSettings, tabFamily);
  const trainingIsRecommended =
    recommendedTraining !== null &&
    (Object.keys(recommendedTraining) as (keyof TrainingParamsDraft)[]).every(
      (key) => recommendedTraining[key] === defaults.training_params[tabFamily][key],
    );

  /**
   * Reset to recommended for one prompt, at the end of its label row. `keys` are every
   * draft key the box writes (the shared planner prompt writes its legacy family copies
   * too); the first is the one compared. Hidden when the server sent no recommendation.
   */
  function promptReset(keys: readonly [keyof PromptsDraft, ...(keyof PromptsDraft)[]]) {
    const recommended = recommendedPrompt(loadedSettings, keys[0]);
    if (recommended === null) return undefined;
    return (
      <Button
        size="sm"
        disabled={defaults[keys[0]] === recommended}
        onClick={() => setDefaults({ ...defaults, ...Object.fromEntries(keys.map((key) => [key, recommended])) })}
      >
        {t("settings.reset_recommended")}
      </Button>
    );
  }

  function tokenRow(name: TokenName) {
    return (
      <TokenRow
        name={name}
        masked={loadedSettings.tokens[name] ?? { present: false, last4: null }}
        editing={editingTokens.has(name)}
        cleared={clearedTokens.has(name)}
        value={tokens[name]}
        outcome={testResults[name]}
        testing={testing === name}
        onEdit={() => updateForm((current) => ({ ...current, editingTokens: new Set(current.editingTokens).add(name) }))}
        onChange={(value) => updateForm((current) => ({ ...current, tokens: { ...current.tokens, [name]: value } }))}
        onClear={() =>
          updateForm((current) => ({
            ...current,
            clearedTokens: new Set(current.clearedTokens).add(name),
            tokens: { ...current.tokens, [name]: "" },
          }))
        }
        onCancel={() =>
          updateForm((current) => {
            const editing = new Set(current.editingTokens);
            const cleared = new Set(current.clearedTokens);
            editing.delete(name);
            cleared.delete(name);
            return { ...current, editingTokens: editing, clearedTokens: cleared, tokens: { ...current.tokens, [name]: "" } };
          })
        }
        onTest={() => void handleTest(name)}
      />
    );
  }

  function endpointRow(name: EndpointName) {
    return (
      <EndpointRow
        name={name}
        view={loadedSettings.endpoints[name] ?? { value: null, source: null }}
        value={endpoints[name]}
        onChange={(value) => updateForm((current) => ({ ...current, endpoints: { ...current.endpoints, [name]: value } }))}
      />
    );
  }

  const editModel = defaults.edit_model || EFFECTIVE_DEFAULTS.edit_model;
  // A stored alias this build does not know still shows as itself, rather than the
  // dropdown naming a model that is not the one in use.
  const editModelOptions: string[] = isEditModel(editModel) ? [...EDIT_MODELS] : [...EDIT_MODELS, editModel];

  const typeTabOptions = WORKFLOW_TYPES.map((type) => ({ value: type, label: t(TYPE_LABEL_KEY[type]) }));
  const coverageTypeTabOptions = COVERAGE_AXES_TYPES.map((type) => ({ value: type, label: t(TYPE_LABEL_KEY[type]) }));
  const familyTabOptions = TRAINING_FAMILIES.map((family) => ({ value: family, label: t(FAMILY_LABEL_KEY[family]) }));
  // Sits on the one box it changes, so picking a family visibly changes what is under it.
  const familySwitch = (
    <SegmentedControl
      size="sm"
      className="justify-self-start"
      label={t("settings.family_tabs_label")}
      options={familyTabOptions}
      value={tabFamily}
      onValueChange={(family) => showTabs({ family })}
    />
  );
  const connectionTabOptions = CONNECTION_PLATFORMS.map((platform) => ({
    value: platform,
    label: t(TOKEN_LABEL_KEY[PLATFORM_TOKEN[platform]]),
  }));
  const axesErrorIdBase = `${panelIdBase}-axis-name`;

  return (
    <RailLayout rail={<SettingsNav current={section} dirtySections={dirtySections} />}>
      {/* One shrinkable column: a tab row that scrolls must not widen the cards. */}
      <div ref={contentRef} data-settings-section className="grid grid-cols-[minmax(0,1fr)] gap-4">
      {section === "coverage-axes" ? (
        <Card className="grid gap-4">
          <SectionHead as="h2" title={t("settings.axes_title")} />
          <TabBar
            label={t("settings.axes_type_tabs")}
            options={coverageTypeTabOptions}
            value={coverageType}
            onChange={(type) => showTabs({ type })}
            panelId={`${panelIdBase}-axes`}
            trailing={
              <Button
                size="sm"
                className="mb-1"
                onClick={() =>
                  setDefaults({
                    ...defaults,
                    axes_catalog: resetAxesCatalogType(defaults.axes_catalog, coverageType),
                  })
                }
              >
                {t("settings.reset_recommended")}
              </Button>
            }
          />

          <div id={`${panelIdBase}-axes`} role="tabpanel" className="grid gap-4">
          {/* Below sm each axis stacks as one block (name and remove, then values, then
              Pre-select), so a phone sees every control without scrolling sideways. */}
          <DataTable className="max-sm:block max-sm:[&_tbody]:block sm:min-w-(--table-min-width)">
            <thead className="max-sm:hidden">
              <tr>
                <TableHeaderCell className="w-(--table-col-md)">{t("settings.axes_name_label")}</TableHeaderCell>
                <TableHeaderCell>{t("settings.axes_values_label")}</TableHeaderCell>
                <TableHeaderCell className="w-(--table-col-sm) text-center">
                  {t("settings.axes_recommended_col")}
                </TableHeaderCell>
                <TableHeaderCell className="w-(--spacing-5)">
                  <span className="sr-only">{t("settings.axes_actions_col")}</span>
                </TableHeaderCell>
              </tr>
            </thead>
            <TableBody>
              {(defaults.axes_catalog[coverageType] ?? []).map((axis, axisIndex) => {
                const updateAxis = (patch: Partial<typeof axis>) =>
                  setDefaults({
                    ...defaults,
                    axes_catalog: {
                      ...defaults.axes_catalog,
                      [coverageType]: (defaults.axes_catalog[coverageType] ?? []).map((row, i) =>
                        i === axisIndex ? { ...row, ...patch } : row,
                      ),
                    },
                  });
                const nameFieldId = axisNameFieldId(coverageType, axisIndex);
                const nameMissing = (nameless[coverageType] ?? []).includes(axisIndex);
                const nameError = errorVisible(nameFieldId, nameMissing);
                const nameErrorId = `${axesErrorIdBase}-${axisIndex}`;
                return (
                <tr
                  key={`${coverageType}-${axisIndex}`}
                  className={cn(
                    "max-sm:grid max-sm:grid-cols-[minmax(0,1fr)_auto] max-sm:gap-x-2 max-sm:gap-y-3",
                    "max-sm:border-b max-sm:border-border max-sm:p-3 max-sm:last:border-b-0",
                  )}
                >
                  <TableCell className={cn(AXIS_STACKED_CELL, "align-top max-sm:col-start-1 max-sm:row-start-1")}>
                    <div className="grid gap-1">
                      <Input
                        aria-label={t("settings.axes_name_label")}
                        data-settings-field={nameFieldId}
                        invalid={nameError}
                        aria-describedby={nameError ? nameErrorId : undefined}
                        value={axis.name}
                        onChange={(event) => {
                          updateAxis({ name: event.target.value });
                          settleField(
                            nameFieldId,
                            event.target.value.trim() === "" && axis.values.some((value) => value.trim() !== ""),
                          );
                        }}
                        onFocus={() => focusField(nameFieldId, nameMissing)}
                        onBlur={() => touch(nameFieldId)}
                      />
                      {nameError ? <ErrorText id={nameErrorId}>{t("settings.axes_name_required")}</ErrorText> : null}
                    </div>
                  </TableCell>
                  <TableCell className={cn(AXIS_STACKED_CELL, "max-sm:col-span-2 max-sm:row-start-2")}>
                    <ValuePillsEditor
                      values={axis.values}
                      selected={axis.defaultValues ?? axis.values}
                      selectLabel={(value) => t("settings.axes_value_default", { value })}
                      // At least one value stays picked: an empty pick means "all" to
                      // the planner, which is not what un-picking the last one asks for.
                      onSelectedChange={(defaultValues) => {
                        if (defaultValues.length > 0) updateAxis({ defaultValues });
                      }}
                      label={t("settings.axes_values_label")}
                      placeholder={t("settings.axes_value_add_placeholder")}
                      removeLabel={(value) => t("settings.axes_value_remove", { value })}
                      onChange={(values) =>
                        updateAxis({
                          values,
                          // A value that left the menu cannot stay picked by default.
                          ...(axis.defaultValues
                            ? { defaultValues: axis.defaultValues.filter((value) => values.includes(value)) }
                            : {}),
                        })
                      }
                    />
                  </TableCell>
                  <TableCell className={cn(AXIS_STACKED_CELL, "max-sm:col-span-2 max-sm:row-start-3")}>
                    {/* The column heading names it from sm; below that the words sit beside the box. */}
                    <label className="flex items-center gap-2 text-200 max-sm:min-h-(--touch-target-min) sm:justify-center">
                      <Checkbox
                        className="size-(--icon-size-sm) pointer-coarse:size-(--icon-size-md)"
                        checked={axis.recommended === true}
                        onChange={(event) => updateAxis({ recommended: event.target.checked })}
                      />
                      <span className="sm:sr-only">{t("settings.axes_preselect_row")}</span>
                    </label>
                  </TableCell>
                  <TableCell className={cn(AXIS_STACKED_CELL, "max-sm:col-start-2 max-sm:row-start-1 max-sm:self-start")}>
                    <div className="grid place-items-center">
                      <Button
                        variant="ghost"
                        size="sm"
                        className="pointer-coarse:size-(--touch-target-min)"
                        aria-label={t("settings.axes_remove")}
                        disabled={(defaults.axes_catalog[coverageType] ?? []).length <= 1}
                        onClick={() => {
                          setDefaults({
                            ...defaults,
                            axes_catalog: {
                              ...defaults.axes_catalog,
                              [coverageType]: (defaults.axes_catalog[coverageType] ?? []).filter(
                                (_, i) => i !== axisIndex,
                              ),
                            },
                          });
                        }}
                      >
                        <X aria-hidden className="size-(--icon-size-sm)" />
                      </Button>
                    </div>
                  </TableCell>
                </tr>
                );
              })}
            </TableBody>
          </DataTable>

          <div>
            <Button
              size="sm"
              onClick={() => {
                setDefaults({
                  ...defaults,
                  axes_catalog: {
                    ...defaults.axes_catalog,
                    [coverageType]: [
                      ...(defaults.axes_catalog[coverageType] ?? []),
                      { name: "", values: [], recommended: false },
                    ],
                  },
                });
              }}
            >
              {t("settings.axes_add")}
            </Button>
          </div>
          </div>
        </Card>
      ) : null}

      {section === "generate" ? (
        <Card className="grid gap-4">
          <SectionHead as="h2" title={t("settings.generate_title")} />
          <div className="grid gap-3 sm:grid-cols-2">
            <Field label={t("settings.planner_provider_label")}>
              <Select
                value={defaults.planner_provider || EFFECTIVE_DEFAULTS.planner_provider}
                onChange={(event) => setDefaults({ ...defaults, planner_provider: event.target.value })}
              >
                {PLANNER_PROVIDERS.map((provider) => (
                  <option key={provider} value={provider}>
                    {t(
                      provider === "grok"
                        ? "settings.planner_provider_grok"
                        : "settings.planner_provider_gemini",
                    )}
                  </option>
                ))}
              </Select>
            </Field>
            <Field label={t("settings.edit_model_label")}>
              <Select
                value={editModel}
                onChange={(event) => setDefaults({ ...defaults, edit_model: event.target.value })}
              >
                {editModelOptions.map((model) => (
                  <option key={model} value={model}>
                    {isEditModel(model) ? t(EDIT_MODEL_LABEL_KEY[model]) : model}
                  </option>
                ))}
              </Select>
            </Field>
            {/* Gemini aliases, so the field only means anything while Gemini is answering —
                rest-grok.js ignores a gemini* value and uses its own default either way. */}
            {(defaults.planner_provider || EFFECTIVE_DEFAULTS.planner_provider) === "gemini" ? (
              <Field label={t("settings.default_planner_model_label")}>
                <Select
                  value={defaults.planner_model}
                  onChange={(event) => setDefaults({ ...defaults, planner_model: event.target.value })}
                >
                  <option value="">
                    {t("settings.uses_default", { value: EFFECTIVE_DEFAULTS.planner_model })}
                  </option>
                  {GEMINI_MODELS.map((model) => (
                    <option key={model} value={model}>
                      {model}
                    </option>
                  ))}
                </Select>
              </Field>
            ) : null}
          </div>
          <Field
            label={t("settings.planner_prompt_label")}
            labelAction={promptReset(["planner_prompt", "planner_prompt_sdxl", "planner_prompt_flux", "planner_prompt_krea"])}
          >
            <Textarea
              className="font-mono text-200"
              rows={12}
              value={defaults.planner_prompt}
              onChange={(event) =>
                setDefaults({
                  ...defaults,
                  planner_prompt: event.target.value,
                  planner_prompt_sdxl: event.target.value,
                  planner_prompt_flux: event.target.value,
                  planner_prompt_krea: event.target.value,
                })
              }
              placeholder={t("settings.uses_default", { value: t("settings.built_in") })}
            />
          </Field>
          <TabBar
            label={t("settings.planner_type_tabs")}
            options={typeTabOptions}
            value={tabType}
            onChange={(type) => showTabs({ type })}
            panelId={`${panelIdBase}-generate`}
          />
          <div id={`${panelIdBase}-generate`} role="tabpanel" className="grid gap-4 lg:grid-cols-2">
            <Field
              label={t("settings.planner_type_label", { type: t(TYPE_LABEL_KEY[tabType]) })}
              labelAction={promptReset([plannerTypePromptKey(tabType)])}
            >
              <Textarea
                className="font-mono text-200"
                rows={14}
                value={defaults[plannerTypePromptKey(tabType)]}
                onChange={(event) =>
                  setDefaults({ ...defaults, [plannerTypePromptKey(tabType)]: event.target.value })
                }
                placeholder={t("settings.uses_default", { value: t("settings.built_in") })}
              />
            </Field>
            <Field
              label={t("settings.trigger_word_prompt_label")}
              labelAction={promptReset([triggerPromptKey(tabFamily)])}
            >
              {(control) => (
                <>
                  {familySwitch}
                  <Textarea
                    {...control}
                    className="font-mono text-200"
                    rows={14}
                    value={defaults[triggerPromptKey(tabFamily)]}
                    onChange={(event) =>
                      setDefaults({ ...defaults, [triggerPromptKey(tabFamily)]: event.target.value })
                    }
                    placeholder={t("settings.uses_default", { value: t("settings.built_in") })}
                  />
                </>
              )}
            </Field>
          </div>
        </Card>
      ) : null}

      {section === "captions" ? (
      <Card className="grid gap-4">
        <SectionHead as="h2" title={t("settings.captions_title")} />
        <TabBar
          label={t("settings.caption_type_tabs")}
          options={typeTabOptions}
          value={tabType}
          onChange={(type) => showTabs({ type })}
          panelId={`${panelIdBase}-captions`}
        />
        <div id={`${panelIdBase}-captions`} role="tabpanel" className="grid gap-4 lg:grid-cols-2">
          <Field
            label={t("settings.caption_type_prompt_label", { type: t(TYPE_LABEL_KEY[tabType]) })}
            labelAction={promptReset([captionTypePromptKey(tabType)])}
          >
            <Textarea
              className="font-mono text-200"
              rows={14}
              value={defaults[captionTypePromptKey(tabType)]}
              onChange={(event) =>
                setDefaults({ ...defaults, [captionTypePromptKey(tabType)]: event.target.value })
              }
              placeholder={t("settings.uses_default", { value: t("settings.built_in") })}
            />
          </Field>
          <Field
            label={t("settings.caption_prompt_label")}
            labelAction={promptReset([captionPromptKey(tabFamily)])}
          >
            {(control) => (
              <>
                {familySwitch}
                <Textarea
                  {...control}
                  className="font-mono text-200"
                  rows={14}
                  value={defaults[captionPromptKey(tabFamily)]}
                  onChange={(event) =>
                    setDefaults({ ...defaults, [captionPromptKey(tabFamily)]: event.target.value })
                  }
                  placeholder={t("settings.uses_default", { value: t("settings.built_in") })}
                />
              </>
            )}
          </Field>
        </div>
      </Card>
      ) : null}

      {section === "listing" ? (
        <Card className="grid gap-4">
          <SectionHead as="h2" title={t("settings.listing_title")} />
          <Field
            label={t("settings.listing_prompt_label")}
            help={t("settings.listing_prompt_help")}
            labelAction={promptReset(["listing_prompt"])}
          >
            <Textarea
              className="font-mono text-200"
              rows={18}
              value={defaults.listing_prompt}
              onChange={(event) => setDefaults({ ...defaults, listing_prompt: event.target.value })}
              placeholder={t("settings.uses_default", { value: t("settings.built_in") })}
            />
          </Field>
        </Card>
      ) : null}

      {section === "training" ? (
      <Card className="grid gap-4">
        <SectionHead as="h2" title={t("settings.training_title")} />
        <TabBar
          label={t("settings.family_tabs_label")}
          options={familyTabOptions}
          value={tabFamily}
          onChange={(family) => showTabs({ family })}
          panelId={`${panelIdBase}-training`}
          trailing={
            recommendedTraining ? (
              <Button
                size="sm"
                className="mb-1"
                disabled={trainingIsRecommended}
                onClick={() => setTrainingParams(tabFamily, recommendedTraining)}
              >
                {t("settings.reset_recommended")}
              </Button>
            ) : undefined
          }
        />
        <div id={`${panelIdBase}-training`} role="tabpanel" className="grid gap-4">
          <TrainingRecipeFields
            family={tabFamily}
            params={defaults.training_params[tabFamily]}
            errorFor={(key) => visibleTrainingError(tabFamily, key)}
            onFocus={(key) => focusField(trainingFieldId(tabFamily, key), Boolean(trainingErrors[tabFamily][key]))}
            onBlur={(key) => touch(trainingFieldId(tabFamily, key))}
            onChange={(patch) => {
              const next = { ...defaults.training_params[tabFamily], ...patch };
              setTrainingParams(tabFamily, next);
              const nextErrors = trainingParamErrors(next);
              const edited = Object.keys(patch).map((key) => trainingFieldId(tabFamily, key as TrainingNumericKey));
              for (const key of Object.keys(patch) as TrainingNumericKey[]) {
                settleField(trainingFieldId(tabFamily, key), Boolean(nextErrors[key]));
              }
              if (edited.some((id) => rejectedFields.has(id))) {
                setRejectedFields((current) => new Set([...current].filter((id) => !edited.includes(id))));
              }
            }}
          />
        </div>
      </Card>
      ) : null}

      {section === "connections" ? (
      <Card className="grid gap-4">
        <SectionHead as="h2" title={t("settings.connections_title")} />
        <TabBar
          label={t("settings.connections_platform_tabs")}
          options={connectionTabOptions}
          value={connectionPlatform}
          onChange={(platform: ConnectionPlatform) => showTabs({ platform })}
          panelId={`${panelIdBase}-connections`}
        />

        <div id={`${panelIdBase}-connections`} role="tabpanel" className="grid gap-4">
          {tokenRow(PLATFORM_TOKEN[connectionPlatform])}
          {connectionPlatform === "runpod" ? (
            <>
              {endpointRow("qwen_edit")}
              {endpointRow("lora_train")}
              {endpointRow("preview")}
            </>
          ) : null}
          {connectionPlatform === "tensorart" ? (
            <Field label={t("settings.default_tensorart_probe_label")}>
              <Input
                className="font-mono"
                placeholder={EFFECTIVE_DEFAULTS.tensorart_probe_model}
                value={defaults.tensorart_probe_model}
                onChange={(event) => setDefaults({ ...defaults, tensorart_probe_model: event.target.value })}
              />
            </Field>
          ) : null}
        </div>
      </Card>
      ) : null}

      {/* Pinned only while there is something to save or a save result to read; an
          idle bar of two grey buttons would only cover the prompts on a phone. */}
      <ActionBar
        sticky={dirty || saving || saveError !== null || justSaved}
        trail={
          <>
            {/* Beside the button that was pressed, where the eye already is. */}
            {justSaved && !dirty && !saveError ? (
              <p role="status" className={cn("m-0 mr-1 flex items-center gap-1 text-200 text-success-strong", confirmationClassName)}>
                <ConfirmationTick />
                {t("settings.saved")}
              </p>
            ) : null}
            <Button disabled={!dirty || saving} onClick={handleCancel}>
              {t("wizard.cancel")}
            </Button>
            <Button variant="primary" busy={saving} disabled={!dirty} onClick={() => void handleSave()}>
              {saving ? t("settings.saving") : t("settings.save")}
            </Button>
          </>
        }
      >
        {saveError ? (
          <ActionError error={saveError} fallbackKey="settings.save_error" onRetry={() => void handleSave()} />
        ) : null}
      </ActionBar>
      </div>
    </RailLayout>
  );
}

function TokenRow({
  name,
  masked,
  editing,
  cleared,
  value,
  outcome,
  testing,
  onEdit,
  onChange,
  onClear,
  onCancel,
  onTest,
}: {
  name: TokenName;
  masked: { present: boolean; last4: string | null; source?: "settings" | "env" | null };
  editing: boolean;
  cleared: boolean;
  value: string;
  outcome?: TokenTestOutcome;
  testing: boolean;
  onEdit: () => void;
  onChange: (value: string) => void;
  onClear: () => void;
  onCancel: () => void;
  onTest: () => void;
}) {
  const [revealed, setRevealed] = useState(false);
  const inputRef = useRef<HTMLInputElement>(null);
  const wasEditing = useRef(editing);
  const provider = t(TOKEN_LABEL_KEY[name]);
  // A value inherited from the environment is muted, one saved in Settings is not, and
  // the label says once where it comes from.
  const fromEnv = masked.present && masked.source === "env" && !cleared;

  // Focus follows the press that swapped the paste box in for the masked one; dropping
  // it strands the caret (apps/lora-studio/web/CLAUDE.md "Move focus deliberately after a
  // navigational action"). Only on that change, so switching tabs never steals focus.
  useEffect(() => {
    if (editing && !wasEditing.current) inputRef.current?.focus();
    wasEditing.current = editing;
  }, [editing]);

  // Test probes the token the *server* holds (POST /settings/tokens/:name/test sends no
  // body), so while there is an unsaved value in the box it would answer about the old
  // token and read as a verdict on the new one — which is exactly how a pasted random
  // string came back "Connected" (review round 1). Disabled until the draft is saved.
  const pendingChange = cleared || value.trim() !== "";
  // Cleared and not retyped: the box says the saved key goes on Save, and only Cancel stays.
  const pendingRemoval = cleared && !editing;

  return (
    <Field label={t("settings.token_label")} labelNote={fromEnv ? t("settings.from_env") : undefined}>
      {(control) => (
        <div className="grid gap-1">
          <div className="flex flex-wrap items-center gap-2">
            {editing ? (
              <div className="relative min-w-[0px] flex-1 basis-full sm:basis-(--table-col-lg)">
                <Input
                  {...control}
                  ref={inputRef}
                  className="pr-(--control-height) font-mono"
                  type={revealed ? "text" : "password"}
                  autoComplete="off"
                  spellCheck={false}
                  data-1p-ignore
                  placeholder={t("settings.token_new_placeholder")}
                  value={value}
                  onChange={(event) => onChange(event.target.value)}
                  onKeyDown={(event) => {
                    if (event.key === "Escape") {
                      event.preventDefault();
                      onCancel();
                    }
                  }}
                />
                <Button
                  variant="ghost"
                  size="sm"
                  className="absolute top-1/2 right-1 -translate-y-1/2 px-1"
                  aria-label={revealed ? t("settings.hide_key") : t("settings.show_key")}
                  aria-pressed={revealed}
                  onClick={() => setRevealed((current) => !current)}
                >
                  {revealed ? (
                    <EyeOff aria-hidden className="size-(--icon-size-sm)" />
                  ) : (
                    <Eye aria-hidden className="size-(--icon-size-sm)" />
                  )}
                </Button>
              </div>
            ) : (
              <Input
                {...control}
                className={cn(
                  "flex-1 basis-full font-mono sm:basis-(--table-col-lg)",
                  fromEnv && "text-muted-foreground",
                )}
                value={masked.present && !pendingRemoval ? t("settings.token_masked", { last4: masked.last4 ?? "" }) : ""}
                placeholder={pendingRemoval ? t("settings.token_removed_on_save") : t("settings.token_none")}
                readOnly
                onClick={onEdit}
              />
            )}
            {editing || pendingRemoval ? (
              <Button size="sm" onClick={onCancel}>
                {t("wizard.cancel")}
              </Button>
            ) : (
              <Button size="sm" onClick={onEdit}>
                {masked.present ? t("settings.edit") : t("settings.add_key")}
              </Button>
            )}
            {masked.present && masked.source === "settings" && !cleared ? (
              <Button size="sm" variant="ghost" onClick={onClear}>
                {t("settings.clear")}
              </Button>
            ) : null}
            {/* Nothing to test until a key exists. */}
            {masked.present && !pendingRemoval ? (
              <Button size="sm" busy={testing} disabled={pendingChange} onClick={onTest}>
                {testing ? t("settings.testing") : t("settings.test")}
              </Button>
            ) : null}
          </div>
          {pendingRemoval && masked.present ? (
            <HelpText>{t("settings.token_remove_pending", { provider })}</HelpText>
          ) : pendingChange && masked.present ? (
            <HelpText>{t("settings.test_needs_save")}</HelpText>
          ) : null}
          {testing ? (
            // The badge's own box, so the line keeps its height when the verdict replaces it.
            <p role="status" className="m-0 text-caption text-muted-foreground">
              <span className="inline-flex border border-transparent py-1 leading-tight">{t("settings.test_checking")}</span>
            </p>
          ) : outcome && !pendingChange ? (
            <TestOutcomeLine outcome={outcome} provider={provider} />
          ) : null}
        </div>
      )}
    </Field>
  );
}

/**
 * A key test's outcome. "Key rejected" only when the provider refused the key; any
 * other failure says the test did not run and what to do next, so a working key is not
 * replaced because the provider, the network or our server had a bad moment.
 */
function TestOutcomeLine({ outcome, provider }: { outcome: TokenTestOutcome; provider: string }) {
  let badge;
  let detail: ReactNode;
  switch (outcome.kind) {
    case "ok":
      badge = <Badge intent="ok">{t("settings.test_ok")}</Badge>;
      detail = outcome.detail;
      break;
    case "rejected":
      badge = <Badge intent="bad">{t("settings.test_rejected")}</Badge>;
      detail = t("settings.test_rejected_detail", { provider });
      break;
    case "session_ended":
      badge = <Badge intent="warn">{t("settings.test_not_run")}</Badge>;
      detail = (
        <>
          {t("settings.test_session_ended")}
          <Button asChild variant="link" size="inline">
            <Link href={routes.login(routes.settings("connections"))}>{t("settings.sign_in_again")}</Link>
          </Button>
        </>
      );
      break;
    case "failed":
      badge = <Badge intent="warn">{t("settings.test_not_run")}</Badge>;
      detail = errorMessage(outcome.error, "settings.test_error");
      break;
    default:
      badge = <Badge intent="warn">{t("settings.test_not_run")}</Badge>;
      detail = t(
        outcome.kind === "unreachable"
          ? "settings.test_unreachable_detail"
          : outcome.kind === "missing"
            ? "settings.test_missing_detail"
            : "settings.test_unexpected_detail",
        { provider },
      );
  }
  return (
    <p role="status" className="m-0 flex flex-wrap items-center gap-2 text-caption">
      {badge}
      {detail}
    </p>
  );
}

/**
 * A RunPod endpoint id — a routing value, not a secret, so it is a plain always-editable
 * field rather than TokenRow's click-to-reveal. Blank shows the resolved env fallback as
 * a placeholder (never captured into the box) or "Not set"; the label says when the
 * value comes from the environment.
 */
function EndpointRow({
  name,
  view,
  value,
  onChange,
}: {
  name: EndpointName;
  view: { value: string | null; source: "settings" | "env" | null };
  value: string;
  onChange: (value: string) => void;
}) {
  const fromEnv = view.source === "env";

  return (
    <Field label={t(ENDPOINT_LABEL_KEY[name])} labelNote={fromEnv ? t("settings.from_env") : undefined}>
      <Input
        className="font-mono"
        placeholder={fromEnv ? (view.value ?? "") : t("settings.unset")}
        value={value}
        onChange={(event) => onChange(event.target.value)}
      />
    </Field>
  );
}

/**
 * One family's training recipe. Every field is the same width and the numeric ones share
 * the worker's bounds (TRAINING_PARAM_BOUNDS, from training.dtos.js); a value outside
 * them says the allowed range once the field is left.
 */
function TrainingRecipeFields({
  family,
  params,
  errorFor,
  onFocus,
  onBlur,
  onChange,
}: {
  family: TrainingFamily;
  params: TrainingParamsDraft;
  errorFor: (key: TrainingNumericKey) => string | undefined;
  onFocus: (key: TrainingNumericKey) => void;
  onBlur: (key: TrainingNumericKey) => void;
  onChange: (patch: Partial<TrainingParamsDraft>) => void;
}) {
  const numberField = (key: TrainingNumericKey, label: MessageKey) => {
    const bounds = TRAINING_PARAM_BOUNDS[key];
    const error = errorFor(key);
    const auto = TRAINING_AUTO_KEYS.includes(key);
    return (
      <Field label={t(label)} error={error} hint={auto ? t("settings.training_repeats_hint") : undefined}>
        <Input
          type="number"
          placeholder={auto ? t("settings.training_auto") : undefined}
          data-settings-field={trainingFieldId(family, key)}
          min={bounds.min}
          max={bounds.max}
          step={bounds.integer ? undefined : "any"}
          invalid={Boolean(error)}
          value={params[key]}
          onChange={(event) => onChange({ [key]: event.target.value })}
          onFocus={() => onFocus(key)}
          onBlur={() => onBlur(key)}
        />
      </Field>
    );
  };

  const choiceField = (
    key: (typeof TRAINING_CHOICE_KEYS)[number],
    label: MessageKey,
    options: readonly string[],
  ) => (
    <Field label={t(label)}>
      <Select value={params[key]} onChange={(event) => onChange({ [key]: event.target.value })}>
        {options.map((option) => (
          <option key={option} value={option}>
            {option}
          </option>
        ))}
      </Select>
    </Field>
  );

  return (
    <>
      <div className="grid items-start gap-3 sm:grid-cols-2">
        {numberField("epochs", "settings.training_epochs_label")}
        {numberField("repeats", "settings.training_repeats_label")}
        {numberField("lr", "settings.training_lr_label")}
        {numberField("save_every", "settings.training_save_every_label")}
        {numberField("network_dim", "settings.training_network_dim_label")}
        {numberField("alpha", "settings.training_alpha_label")}
        {numberField("resolution", "settings.training_resolution_label")}
        {numberField("batch_size", "settings.training_batch_size_label")}
        {choiceField("scheduler", "settings.training_scheduler_label", SCHEDULERS)}
        {choiceField("optimizer", "settings.training_optimizer_label", OPTIMIZERS)}
        {choiceField("precision", "settings.training_precision_label", PRECISIONS)}
      </div>
      <Field
        label={t("settings.training_sample_prompt_label")}
        optional
        help={t("settings.training_sample_prompt_help")}
      >
        <Textarea
          rows={4}
          value={params.sample_prompt}
          onChange={(event) => onChange({ sample_prompt: event.target.value })}
        />
      </Field>
    </>
  );
}
