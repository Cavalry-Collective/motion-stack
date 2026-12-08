import { t } from "@/i18n";
import type { MessageKey } from "@/i18n";
import type { WorkflowFamily, WorkflowType } from "@/services/workflows";

/**
 * The workflow `type` enum's display copy — shared by the workflows table (the type
 * column) and the wizard (the Start screen's picker, the wf-context badge). Kept out
 * of `services/workflows.ts` since it reaches into i18n, a view concern the services
 * layer doesn't otherwise touch.
 */
const TYPE_LABEL_KEY: Record<WorkflowType, MessageKey> = {
  character: "type.character",
  clothing: "type.clothing",
  expression: "type.expression",
  pose: "type.pose",
  camera_angle: "type.camera_angle",
  object: "type.object",
  location: "type.location",
};

export function workflowTypeLabel(type: WorkflowType): string {
  return t(TYPE_LABEL_KEY[type]);
}

const FAMILY_LABEL_KEY: Record<WorkflowFamily, MessageKey> = {
  sdxl: "start.family_sdxl",
  flux: "start.family_flux",
  krea: "start.family_krea",
};

/** The base model family's display name: the Model picker and the studio header. */
export function workflowFamilyLabel(family: WorkflowFamily): string {
  return t(FAMILY_LABEL_KEY[family]);
}

/** Each outside service's own spelling of its name. The API sends a lower-case id. */
const PROVIDER_NAMES: Record<string, string> = {
  runpod: "RunPod",
  gemini: "Gemini",
  grok: "Grok",
  civitai: "Civitai",
  tensorart: "Tensor.Art",
};

/** A job's service, as the service writes its name; an unknown id is shown as sent. */
export function providerLabel(provider: string): string {
  return PROVIDER_NAMES[provider] ?? provider;
}
