import { describe, expect, it } from "vitest";

import { ApiError } from "@/services/api-error";
import type { Settings } from "@/services/settings";

import {
  TRAINING_FAMILIES,
  buildSettingsPatch,
  defaultsDraftFrom,
  dirtySectionsIn,
  emptyEndpointsDraft,
  emptyTokensDraft,
  endpointsDraftFrom,
  fieldErrorVisible,
  isDefaultsDirty,
  isEndpointsDirty,
  isSettingsDirty,
  isTokensDirty,
  keepEditsMadeDuringSave,
  namelessAxes,
  settingsDraftFrom,
  tokenTestFailure,
  tokenTestOutcome,
  trainingFieldsFromDetails,
  trainingParamErrors,
  settingsFamilyFrom,
  settingsTypeFrom,
  COVERAGE_AXES_TYPES,
} from "./settings-model";
import type { DefaultsDraft } from "./settings-model";

function settings(overrides: Partial<Settings> = {}): Settings {
  return {
    tokens: {
      runpod: { present: true, last4: "9c41" },
      civitai: { present: false, last4: null },
      tensorart: { present: false, last4: null },
      gemini: { present: true, last4: "xxxx" },
    },
    endpoints: {
      qwen_edit: { value: "ep-qwen", source: "settings" },
      lora_train: { value: "ep-train", source: "settings" },
      preview: { value: "ep-preview-env", source: "env" },
    },
    defaults: { edit_model: "qwen-image-edit-2511-fp8", image_size: "1024" },
    ...overrides,
  };
}

/** Edits the SDXL recipe, which is what the Training section changes now. */
function withEpochs(draft: DefaultsDraft, epochs: string): DefaultsDraft {
  return {
    ...draft,
    training_params: {
      ...draft.training_params,
      sdxl: { ...draft.training_params.sdxl, epochs },
    },
  };
}

describe("TRAINING_FAMILIES", () => {
  it("holds only the families the backend catalogue still offers", () => {
    // A family the GPU workers cannot serve is rejected with CHECKPOINT_UNKNOWN, so it
    // gets no tab and no prompt slot.
    expect(TRAINING_FAMILIES).toEqual(["sdxl", "flux", "krea"]);
  });
});

describe("defaultsDraftFrom", () => {
  it("seeds every field from the stored row, blank for anything unset", () => {
    const defaults = defaultsDraftFrom(settings());
    expect(defaults.edit_model).toBe("qwen-image-edit-2511-fp8");
    expect(defaults).not.toHaveProperty("image_size");
    expect(defaults.planner_model).toBe("");
    expect(defaults.axes_catalog.character[0].name).toBe("viewpoint");
  });

  it("carries one training recipe per offered family and no withdrawn one", () => {
    const defaults = defaultsDraftFrom(settings());
    expect(Object.keys(defaults.training_params)).toEqual(["sdxl", "flux", "krea"]);
  });
});

describe("emptyTokensDraft", () => {
  it("starts every token blank — the API never answers with a real secret", () => {
    expect(emptyTokensDraft()).toEqual({ runpod: "", civitai: "", tensorart: "", gemini: "", xai: "" });
  });
});

describe("endpointsDraftFrom / emptyEndpointsDraft", () => {
  it("starts every endpoint blank", () => {
    expect(emptyEndpointsDraft()).toEqual({
      qwen_edit: "",
      lora_train: "",
      preview: "",
    });
  });

  it("seeds only what Settings itself stored — an env-fallback value stays out of the box", () => {
    const draft = endpointsDraftFrom(settings());
    expect(draft.qwen_edit).toBe("ep-qwen");
    expect(draft.lora_train).toBe("ep-train");
    // preview's value comes from RUNPOD_ENDPOINT_PREVIEW (source: "env"), not Settings —
    // shown as a placeholder in the UI, never captured into the editable draft.
    expect(draft.preview).toBe("");
  });
});

describe("dirty tracking", () => {
  it("ignores server-only image_size in the dirty check; edit_model is editable", () => {
    const loaded = settings();
    const draft = defaultsDraftFrom(loaded);
    expect(isDefaultsDirty(draft, loaded)).toBe(false);
    // A row stored before image size left Settings still loads clean.
    expect(loaded.defaults.image_size).toBe("1024");
    expect(
      isDefaultsDirty({ ...draft, edit_model: "qwen-image-edit-2511" }, loaded),
    ).toBe(true);
  });

  it("isDefaultsDirty tracks training and prompt fields the UI can still change", () => {
    const loaded = settings();
    const draft = defaultsDraftFrom(loaded);
    expect(isDefaultsDirty(withEpochs(draft, "20"), loaded)).toBe(true);
    expect(isDefaultsDirty({ ...draft, caption_prompt_sdxl: "custom" }, loaded)).toBe(true);
  });

  it("isTokensDirty is true for a typed replacement or an explicit clear, never for an untouched blank", () => {
    const blank = emptyTokensDraft();
    expect(isTokensDirty(blank, new Set())).toBe(false);
    expect(isTokensDirty({ ...blank, civitai: "civ_live_new" }, new Set())).toBe(true);
    expect(isTokensDirty(blank, new Set(["gemini"]))).toBe(true);
  });

  it("isEndpointsDirty is true for a typed override or a cleared stored one, never for an untouched blank", () => {
    const loaded = settings();
    const blank = endpointsDraftFrom(loaded);
    expect(isEndpointsDirty(blank, loaded)).toBe(false);
    // preview was never stored, so typing into its box is a new override.
    expect(isEndpointsDirty({ ...blank, preview: "ep-manual" }, loaded)).toBe(true);
    // qwen_edit was stored — blanking its box is a real edit (clears back to env/unset).
    expect(isEndpointsDirty({ ...blank, qwen_edit: "" }, loaded)).toBe(true);
    expect(isEndpointsDirty({ ...blank, qwen_edit: "ep-changed" }, loaded)).toBe(true);
  });

  it("isSettingsDirty is true if any one section is dirty", () => {
    const loaded = settings();
    expect(
      isSettingsDirty({
        settings: loaded,
        defaults: defaultsDraftFrom(loaded),
        tokens: emptyTokensDraft(),
        endpoints: endpointsDraftFrom(loaded),
        clearedTokens: new Set(),
      }),
    ).toBe(false);

    expect(
      isSettingsDirty({
        settings: loaded,
        defaults: withEpochs(defaultsDraftFrom(loaded), "20"),
        tokens: emptyTokensDraft(),
        endpoints: endpointsDraftFrom(loaded),
        clearedTokens: new Set(),
      }),
    ).toBe(true);

    expect(
      isSettingsDirty({
        settings: loaded,
        defaults: defaultsDraftFrom(loaded),
        tokens: emptyTokensDraft(),
        endpoints: { ...endpointsDraftFrom(loaded), preview: "ep-manual" },
        clearedTokens: new Set(),
      }),
    ).toBe(true);
  });
});

describe("buildSettingsPatch", () => {
  it("sends only the sections that actually changed", () => {
    const loaded = settings();
    const patch = buildSettingsPatch({
      settings: loaded,
      defaults: defaultsDraftFrom(loaded),
      tokens: emptyTokensDraft(),
      endpoints: endpointsDraftFrom(loaded),
      clearedTokens: new Set(),
    });
    expect(patch).toEqual({});
  });

  it("includes a typed token as a set, and a cleared one as null", () => {
    const loaded = settings();
    const patch = buildSettingsPatch({
      settings: loaded,
      defaults: defaultsDraftFrom(loaded),
      tokens: { ...emptyTokensDraft(), civitai: "civ_live_new" },
      endpoints: endpointsDraftFrom(loaded),
      clearedTokens: new Set(["gemini"]),
    });
    expect(patch.tokens).toEqual({ civitai: "civ_live_new", gemini: null });
    expect(patch.defaults).toBeUndefined();
  });

  it("includes a typed endpoint override, and a blanked stored one as an explicit null", () => {
    const loaded = settings();
    const draft = endpointsDraftFrom(loaded);
    const patch = buildSettingsPatch({
      settings: loaded,
      defaults: defaultsDraftFrom(loaded),
      tokens: emptyTokensDraft(),
      endpoints: { ...draft, preview: "ep-manual", qwen_edit: "" },
      clearedTokens: new Set(),
    });
    expect(patch.endpoints).toEqual({ preview: "ep-manual", qwen_edit: null });
  });

  it("never PATCHes server-only image_size from Settings", () => {
    const loaded = settings();
    const patch = buildSettingsPatch({
      settings: loaded,
      defaults: {
        ...defaultsDraftFrom(loaded),
        planner_prompt_sdxl: "custom planner",
      },
      tokens: emptyTokensDraft(),
      endpoints: endpointsDraftFrom(loaded),
      clearedTokens: new Set(),
    });
    expect(patch).toEqual({});
  });

  it("PATCHes edit_model when the image edit model changes", () => {
    const loaded = settings({
      defaults: { edit_model: "qwen-image-edit-2511-fp8", image_size: "1024" },
    });
    const patch = buildSettingsPatch({
      settings: loaded,
      defaults: {
        ...defaultsDraftFrom(loaded),
        edit_model: "qwen-image-edit-2511",
      },
      tokens: emptyTokensDraft(),
      endpoints: endpointsDraftFrom(loaded),
      clearedTokens: new Set(),
    });
    expect(patch.defaults?.edit_model).toBe("qwen-image-edit-2511");
    expect(patch.defaults).not.toHaveProperty("image_size");
  });

  it("shows the stored model as it is, so moving off the recommended int8 onto fp8 is a change", () => {
    const loaded = settings({ defaults: { edit_model: "qwen-image-edit-2511-int8" } });
    const draft = defaultsDraftFrom(loaded);
    expect(draft.edit_model).toBe("qwen-image-edit-2511-int8");

    const patch = buildSettingsPatch({
      settings: loaded,
      defaults: { ...draft, edit_model: "qwen-image-edit-2511-fp8" },
      tokens: emptyTokensDraft(),
      endpoints: endpointsDraftFrom(loaded),
      clearedTokens: new Set(),
    });
    expect(patch.defaults?.edit_model).toBe("qwen-image-edit-2511-fp8");

    // An alias this build does not list is kept, not renamed to some other model.
    expect(defaultsDraftFrom(settings({ defaults: { edit_model: "qwen-image-edit-2512-fp4" } })).edit_model).toBe(
      "qwen-image-edit-2512-fp4",
    );
  });

  it("carries a changed editable default through", () => {
    const loaded = settings();
    const patch = buildSettingsPatch({
      settings: loaded,
      defaults: withEpochs(defaultsDraftFrom(loaded), "20"),
      tokens: emptyTokensDraft(),
      endpoints: endpointsDraftFrom(loaded),
      clearedTokens: new Set(),
    });
    expect(patch.defaults?.training_params_sdxl).toEqual({ epochs: 20 });
    expect(patch.defaults?.edit_model).toBeUndefined();
    expect(patch.defaults).not.toHaveProperty("image_size");
  });

  it("sends a cleared repeat count as null, so the step budget sets it, and does not call it an error", () => {
    const loaded = settings({
      defaults: { edit_model: "qwen-image-edit-2511-fp8", image_size: "1024", training_params_sdxl: { epochs: 10, repeats: 10 } },
    });
    const draft = defaultsDraftFrom(loaded);
    const cleared = { ...draft, training_params: { ...draft.training_params, sdxl: { ...draft.training_params.sdxl, repeats: "" } } };
    expect(trainingParamErrors(cleared.training_params.sdxl).repeats).toBeUndefined();
    const patch = buildSettingsPatch({
      settings: loaded,
      defaults: cleared,
      tokens: emptyTokensDraft(),
      endpoints: endpointsDraftFrom(loaded),
      clearedTokens: new Set(),
    });
    expect(patch.defaults?.training_params_sdxl).toEqual({ repeats: null });
    // Already on Auto, a blank is no change.
    expect(isDefaultsDirty(defaultsDraftFrom(settings()), settings())).toBe(false);
  });

  it("PATCHes axes_catalog when coverage values change", () => {
    const loaded = settings();
    const draft = defaultsDraftFrom(loaded);
    draft.axes_catalog = {
      ...draft.axes_catalog,
      character: [
        { name: "viewpoint", values: ["front only"], recommended: true },
        { name: "shot distance", values: ["face"], recommended: true },
      ],
    };
    const patch = buildSettingsPatch({
      settings: loaded,
      defaults: draft,
      tokens: emptyTokensDraft(),
      endpoints: endpointsDraftFrom(loaded),
      clearedTokens: new Set(),
    });
    expect(patch.defaults?.axes_catalog?.character?.[0].values).toEqual(["front only"]);
  });

  it("PATCHes shared planner shell and only the dirty type preservation blocks", () => {
    const loaded = settings({
      defaults: {
        edit_model: "qwen-image-edit-2511-fp8",
        image_size: "1024",
        planner_prompt: "base shell",
        planner_prompt_sdxl: "base shell",
        planner_type_clothing: "keep garment",
        planner_type_object: "keep object",
      },
    });
    const draft = defaultsDraftFrom(loaded);
    draft.planner_prompt = "new base shell";
    draft.planner_type_clothing = "custom garment rules";
    const patch = buildSettingsPatch({
      settings: loaded,
      defaults: draft,
      tokens: emptyTokensDraft(),
      endpoints: endpointsDraftFrom(loaded),
      clearedTokens: new Set(),
    });
    expect(patch.defaults?.planner_prompt).toBe("new base shell");
    expect(patch.defaults?.planner_prompt_sdxl).toBe("new base shell");
    expect(patch.defaults?.planner_type_clothing).toBe("custom garment rules");
    expect(patch.defaults?.planner_type_object).toBeUndefined();
  });
});

describe("dirtySectionsIn", () => {
  function draft(overrides: Partial<Parameters<typeof dirtySectionsIn>[0]> = {}) {
    const loaded = settings();
    return {
      settings: loaded,
      defaults: defaultsDraftFrom(loaded),
      tokens: emptyTokensDraft(),
      endpoints: endpointsDraftFrom(loaded),
      clearedTokens: new Set<never>(),
      ...overrides,
    };
  }

  it("names nothing while the draft matches what is stored", () => {
    expect([...dirtySectionsIn(draft())]).toEqual([]);
  });

  it("names only the section the edit is in, so the rail marks one entry", () => {
    const loaded = settings();
    expect([
      ...dirtySectionsIn(draft({ defaults: withEpochs(defaultsDraftFrom(loaded), "20") })),
    ]).toEqual(["training"]);
    expect([...dirtySectionsIn(draft({ tokens: { ...emptyTokensDraft(), runpod: "rp-new" } }))]).toEqual([
      "connections",
    ]);
    expect([
      ...dirtySectionsIn(draft({ endpoints: { ...endpointsDraftFrom(loaded), lora_train: "ep-new" } })),
    ]).toEqual(["connections"]);
    const axesDraft = defaultsDraftFrom(loaded);
    axesDraft.axes_catalog = {
      ...axesDraft.axes_catalog,
      character: [{ name: "viewpoint", values: ["only"], recommended: true }],
    };
    expect([...dirtySectionsIn(draft({ defaults: axesDraft }))]).toEqual(["coverage-axes"]);
  });

  it("marks nothing for a freshly loaded row; the image editor dirties Generate dataset", () => {
    const loaded = settings();
    expect([...dirtySectionsIn(draft({ defaults: defaultsDraftFrom(loaded) }))]).toEqual([]);
    expect([
      ...dirtySectionsIn(
        draft({
          defaults: {
            ...defaultsDraftFrom(loaded),
            edit_model: "qwen-image-edit-2511",
          },
        }),
      ),
    ]).toEqual(["generate"]);
  });

  it("counts a cleared token as an edit even though its box is empty", () => {
    expect([...dirtySectionsIn(draft({ clearedTokens: new Set(["runpod"]) as Set<never> }))]).toEqual([
      "connections",
    ]);
  });

  it("marks every section holding edits at once", () => {
    const loaded = settings();
    const sections = dirtySectionsIn(
      draft({
        defaults: withEpochs(defaultsDraftFrom(loaded), "20"),
        tokens: { ...emptyTokensDraft(), gemini: "g-new" },
      }),
    );
    expect(sections.has("connections")).toBe(true);
    expect(sections.has("training")).toBe(true);
  });

  it("never marks the access section — password saves through its own button", () => {
    const loaded = settings();
    const sections = dirtySectionsIn(
      draft({ defaults: { ...defaultsDraftFrom(loaded), planner_model: "gemini-2.5-flash" } }),
    );
    expect(sections.has("access")).toBe(false);
  });
});


describe("fieldErrorVisible", () => {
  const base = { id: "training.flux.lr", invalid: true, left: false, saveAttempted: false, focus: null };

  it("shows an error only once the field is left or Save is pressed", () => {
    expect(fieldErrorVisible(base)).toBe(false);
    expect(fieldErrorVisible({ ...base, left: true })).toBe(true);
    expect(fieldErrorVisible({ ...base, saveAttempted: true })).toBe(true);
    expect(fieldErrorVisible({ ...base, left: true, invalid: false })).toBe(false);
  });

  it("raises no new error while a left field is retyped", () => {
    const focus = { id: base.id, errorShownAtFocus: false };
    expect(fieldErrorVisible({ ...base, left: true, focus })).toBe(false);
  });

  it("keeps an error that showed when focus arrived, while the value stays invalid", () => {
    const focus = { id: base.id, errorShownAtFocus: true };
    expect(fieldErrorVisible({ ...base, left: true, focus })).toBe(true);
    expect(fieldErrorVisible({ ...base, left: true, focus, invalid: false })).toBe(false);
  });

  it("judges other fields by their own state while one has focus", () => {
    const focus = { id: "training.flux.epochs", errorShownAtFocus: false };
    expect(fieldErrorVisible({ ...base, left: true, focus })).toBe(true);
  });
});

describe("tabs in the URL", () => {
  it("reads a known type and falls back to the first one offered", () => {
    expect(settingsTypeFrom("pose")).toBe("pose");
    expect(settingsTypeFrom("nonsense")).toBe("character");
    expect(settingsTypeFrom(null)).toBe("character");
  });

  it("never lands Coverage axes on Character, which plans by composition", () => {
    expect(COVERAGE_AXES_TYPES).not.toContain("character");
    expect(COVERAGE_AXES_TYPES).toHaveLength(6);
    expect(settingsTypeFrom("character", COVERAGE_AXES_TYPES)).toBe("clothing");
    expect(settingsTypeFrom("location", COVERAGE_AXES_TYPES)).toBe("location");
  });

  it("reads a known family and falls back to SDXL", () => {
    expect(settingsFamilyFrom("krea")).toBe("krea");
    expect(settingsFamilyFrom("h3")).toBe("sdxl");
  });
});

describe("captions per type and per family", () => {
  it("seeds, dirties and patches a type's caption guidance on its own key", () => {
    const loaded = settings({ defaults: { caption_prompt_pose: "Caption the clothing, not the pose." } });
    const draft = defaultsDraftFrom(loaded);
    expect(draft.caption_prompt_pose).toBe("Caption the clothing, not the pose.");
    expect(draft.caption_prompt_object).toBe("");

    const edited = { ...draft, caption_prompt_object: "Caption the setting only." };
    const sections = dirtySectionsIn({
      settings: loaded,
      defaults: edited,
      tokens: emptyTokensDraft(),
      clearedTokens: new Set(),
      endpoints: endpointsDraftFrom(loaded),
    });
    expect([...sections]).toEqual(["captions"]);

    const patch = buildSettingsPatch({
      settings: loaded,
      defaults: edited,
      tokens: emptyTokensDraft(),
      clearedTokens: new Set(),
      endpoints: endpointsDraftFrom(loaded),
    });
    expect(patch.defaults).toEqual({ caption_prompt_object: "Caption the setting only." });
  });

  it("counts the planner choice under Generate dataset, not Connections", () => {
    const loaded = settings();
    const sections = dirtySectionsIn({
      settings: loaded,
      defaults: { ...defaultsDraftFrom(loaded), planner_provider: "gemini" },
      tokens: emptyTokensDraft(),
      clearedTokens: new Set(),
      endpoints: endpointsDraftFrom(loaded),
    });
    expect([...sections]).toEqual(["generate"]);
  });
});

describe("coverage axes keep their default selection", () => {
  it("loads, edits and saves each axis's picked values", () => {
    const loaded = settings({
      defaults: {
        axes_catalog: {
          pose: [{ name: "viewpoint", values: ["front", "side", "back"], defaultValues: ["front", "gone"], recommended: true }],
        },
      },
    });
    const draft = defaultsDraftFrom(loaded);
    expect(draft.axes_catalog.pose[0].defaultValues).toEqual(["front"]);

    draft.axes_catalog = { ...draft.axes_catalog, pose: [{ ...draft.axes_catalog.pose[0], defaultValues: ["front", "side"] }] };
    const patch = buildSettingsPatch({
      settings: loaded,
      defaults: draft,
      tokens: emptyTokensDraft(),
      clearedTokens: new Set(),
      endpoints: endpointsDraftFrom(loaded),
    });
    expect(patch.defaults?.axes_catalog?.pose?.[0].defaultValues).toEqual(["front", "side"]);
  });
});

describe("training recipe bounds", () => {
  const recipe = {
    epochs: "10",
    repeats: "10",
    lr: "0.0001",
    network_dim: "16",
    alpha: "16",
    resolution: "1024",
    batch_size: "1",
    save_every: "2",
    scheduler: "constant",
    optimizer: "adamw8bit",
    precision: "bf16",
    sample_prompt: "",
  };

  it("passes the recommended recipe", () => {
    expect(trainingParamErrors(recipe)).toEqual({});
  });

  it("flags a value outside the worker's bounds, a fraction where a whole number is due, and anything unreadable", () => {
    expect(trainingParamErrors({ ...recipe, epochs: "999", lr: "-0.5" })).toEqual({ epochs: "range", lr: "range" });
    expect(trainingParamErrors({ ...recipe, repeats: "2.5" })).toEqual({ repeats: "range" });
    expect(trainingParamErrors({ ...recipe, network_dim: "", alpha: "abc", resolution: "1e" })).toEqual({
      network_dim: "range",
      alpha: "range",
      resolution: "range",
    });
    expect(trainingParamErrors({ ...recipe, lr: "0.0000001" })).toEqual({});
  });

  it("holds save every N epochs to no more than the epochs", () => {
    expect(trainingParamErrors({ ...recipe, epochs: "6", save_every: "8" })).toEqual({ save_every: "over_epochs" });
    expect(trainingParamErrors({ ...recipe, epochs: "6", save_every: "6" })).toEqual({});
  });

  it("keeps a cleared or unreadable field an edit, so the form stays dirty and can say what is wrong", () => {
    const loaded = settings({ defaults: { training_params_sdxl: { epochs: 10 } } });
    expect(isDefaultsDirty(withEpochs(defaultsDraftFrom(loaded), "abc"), loaded)).toBe(true);
    expect(isDefaultsDirty(withEpochs(defaultsDraftFrom(loaded), ""), loaded)).toBe(true);
    expect(isDefaultsDirty(withEpochs(defaultsDraftFrom(loaded), "10"), loaded)).toBe(false);
  });

  it("reads the training fields a rejected save named, and leaves the rest for the generic message", () => {
    expect(
      trainingFieldsFromDetails([
        { field: "defaults.training_params_sdxl.epochs" },
        { field: "defaults.training_params_krea.lr" },
        { field: "defaults.planner_model" },
        { field: "defaults.training_params_h3.epochs" },
      ]),
    ).toEqual([
      { family: "sdxl", key: "epochs" },
      { family: "krea", key: "lr" },
    ]);
  });
});

describe("edits made during a save", () => {
  it("keeps what the user typed while the request was out, and takes the saved value everywhere else", () => {
    const before = settings({ defaults: { training_params_sdxl: { epochs: 12, repeats: 6 }, listing_prompt: "old" } });
    const sent = settingsDraftFrom(before);
    sent.defaults = { ...withEpochs(sent.defaults, "20"), listing_prompt: "new" };
    sent.tokens = { ...sent.tokens, civitai: "civitai-key" };
    sent.editingTokens = new Set(["civitai"]);

    // While the save was out: Repeats 6 -> 8, and a Gemini key opened for editing.
    const current = {
      ...sent,
      defaults: {
        ...sent.defaults,
        training_params: {
          ...sent.defaults.training_params,
          sdxl: { ...sent.defaults.training_params.sdxl, repeats: "8" },
        },
      },
      editingTokens: new Set(["civitai", "gemini"] as const),
    };

    const saved = settings({
      tokens: { ...before.tokens, civitai: { present: true, last4: "-key", source: "settings" } },
      defaults: { training_params_sdxl: { epochs: 20, repeats: 6 }, listing_prompt: "new" },
    });
    const next = keepEditsMadeDuringSave(settingsDraftFrom(saved), sent, current);

    expect(next.defaults.training_params.sdxl.repeats).toBe("8");
    expect(next.defaults.training_params.sdxl.epochs).toBe("20");
    expect(next.defaults.listing_prompt).toBe("new");
    // The saved key leaves its box; the one opened during the save stays open.
    expect(next.tokens.civitai).toBe("");
    expect([...next.editingTokens]).toEqual(["gemini"]);
    expect(isSettingsDirty({ settings: saved, ...next })).toBe(true);
  });
});

describe("coverage axes with no name", () => {
  it("finds rows holding values but no name; an empty abandoned row is not one", () => {
    expect(
      namelessAxes({
        clothing: [
          { name: "wearer", values: ["slim woman, East Asian"] },
          { name: "", values: ["red", "blue"] },
          { name: " ", values: [] },
        ],
        pose: [{ name: "stance", values: ["standing"] }],
      }),
    ).toEqual({ clothing: [1] });
  });
});

describe("key test outcomes", () => {
  it("calls a key rejected only when the provider refused it", () => {
    expect(tokenTestOutcome({ ok: true, detail: "Key accepted." })).toEqual({ kind: "ok", detail: "Key accepted." });
    expect(tokenTestOutcome({ ok: false, detail: "x", reason: "rejected" })).toEqual({ kind: "rejected" });
    expect(tokenTestOutcome({ ok: false, detail: "x", reason: "unreachable" })).toEqual({ kind: "unreachable" });
    // An older backend sends no reason, a newer one may send one we do not know.
    expect(tokenTestOutcome({ ok: false, detail: "x" })).toEqual({ kind: "unexpected" });
    expect(tokenTestOutcome({ ok: false, detail: "x", reason: "quota" })).toEqual({ kind: "unexpected" });
  });

  it("tells an ended session apart from any other failed request", () => {
    const expired = new ApiError({ code: "NOT_AUTHENTICATED", message: "Sign in again.", status: 401 });
    const broken = new ApiError({ code: "INTERNAL_ERROR", message: "Something went wrong", status: 500 });
    expect(tokenTestFailure(expired)).toEqual({ kind: "session_ended" });
    expect(tokenTestFailure(broken)).toEqual({ kind: "failed", error: broken });
  });
});
