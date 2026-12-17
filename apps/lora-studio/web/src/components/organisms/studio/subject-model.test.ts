import { describe, expect, it } from "vitest";

import type { ItemSummary, Plan } from "@/services/workflows";

import {
  continueBlocker,
  isTriggerFollowing,
  isTriggerWordValid,
  nextStepFor,
  screenImageFiles,
  subjectLocks,
  suggestedTrigger,
  triggerFor,
} from "./subject-model";

const draft = {
  name: "Ava",
  trigger: "ava_lora",
  sourceMode: "dataset_expand" as const,
  referenceCount: 3,
  uploadedCount: 0,
};

describe("continueBlocker", () => {
  it("is clear once a named LoRA has a reference", () => {
    expect(continueBlocker(draft)).toBe(null);
  });

  it("asks for the name first", () => {
    expect(continueBlocker({ ...draft, name: "  ", referenceCount: 0 })).toEqual({ field: "name", message: "Add a name" });
  });

  it("asks for a one-word trigger word before the photos", () => {
    expect(continueBlocker({ ...draft, trigger: "my trigger word!", referenceCount: 0 })).toEqual({
      field: "trigger",
      message: "Use a one-word trigger word",
    });
    // No trigger word at all is allowed: the LoRA trains without one.
    expect(continueBlocker({ ...draft, trigger: "" })).toBe(null);
  });

  it("asks for a reference photo on the reference path", () => {
    expect(continueBlocker({ ...draft, referenceCount: 0 })).toEqual({
      field: "images",
      message: "Add at least one reference photo",
    });
  });

  it("counts down to ten images on the uploaded-dataset path", () => {
    const upload = { ...draft, sourceMode: "upload_dataset" as const, referenceCount: 0 };
    expect(continueBlocker({ ...upload, uploadedCount: 3 })).toEqual({ field: "images", message: "Add 7 more images" });
    expect(continueBlocker({ ...upload, uploadedCount: 10 })).toBe(null);
  });

  it("ignores references once the source is an uploaded dataset, and uploads the other way", () => {
    expect(continueBlocker({ ...draft, sourceMode: "upload_dataset", uploadedCount: 12, referenceCount: 0 })).toBe(
      null,
    );
    expect(continueBlocker({ ...draft, uploadedCount: 0 })).toBe(null);
  });
});

describe("trigger word", () => {
  it("is one token: letters, digits and underscores only", () => {
    expect(isTriggerWordValid("mytrigger")).toBe(true);
    expect(isTriggerWordValid("Mei_2")).toBe(true);
    expect(isTriggerWordValid("my trigger")).toBe(false);
    expect(isTriggerWordValid("mei-ling")).toBe(false);
    expect(isTriggerWordValid("hi!")).toBe(false);
  });

  it("is suggested from the name: letters and digits, lower case, eight at most", () => {
    expect(suggestedTrigger("Ava")).toBe("ava_lora");
    expect(suggestedTrigger("Street Jacket 2")).toBe("streetja_lora");
    expect(suggestedTrigger("Zoë")).toBe("zoe_lora");
    expect(suggestedTrigger("  ")).toBe("");
  });

  it("follows the name until the creator types their own", () => {
    expect(triggerFor("Mei", "", false)).toBe("mei_lora");
    expect(triggerFor("Mei", "me1char", true)).toBe("me1char");
    expect(triggerFor("Mei renamed", "me1char", true)).toBe("me1char");
  });
});

describe("nextStepFor", () => {
  it("goes to the plan from references and to captions from an uploaded dataset", () => {
    expect(nextStepFor("dataset_expand")).toBe("plan");
    expect(nextStepFor("upload_dataset")).toBe("captions");
  });
});

describe("isTriggerFollowing", () => {
  it("follows while nothing is saved or the saved word is the suggestion", () => {
    expect(isTriggerFollowing("Mei", null)).toBe(true);
    expect(isTriggerFollowing("Mei", "mei_lora")).toBe(true);
    expect(isTriggerFollowing("Mei", "me1char")).toBe(false);
  });
});

describe("subjectLocks", () => {
  const noItems: ItemSummary = { total: 0, captioned: 0, byStatus: {} };
  const onSubject = {
    currentStep: "start",
    sourceMode: "dataset_expand" as const,
    plan: null,
    itemSummary: noItems,
  };

  it("leaves every field open while the LoRA is on Subject", () => {
    expect(subjectLocks(onSubject)).toEqual({ type: false, family: false, source: false, images: false, effort: false });
  });

  it("pins the source once images are uploaded, so switching cannot mix datasets", () => {
    const uploaded = { ...onSubject, sourceMode: "upload_dataset" as const, itemSummary: { ...noItems, total: 4 } };
    // An uploaded dataset's size is the creator's own, so its effort stays open.
    expect(subjectLocks(uploaded)).toMatchObject({ source: true, images: false, family: false, effort: false });
  });

  it("fixes the source and images after Continue, the type with a plan, the family with a caption and the effort with a generated image", () => {
    const planned = {
      ...onSubject,
      currentStep: "review",
      plan: {} as Plan,
      itemSummary: { total: 24, captioned: 3, byStatus: {} },
    };
    expect(subjectLocks(planned)).toEqual({ type: true, family: true, source: true, images: true, effort: true });
  });
});

describe("screenImageFiles", () => {
  const references = { types: ["image/png", "image/jpeg"], label: "PNG or JPEG" };
  const decodes = async () => true;

  it("keeps the accepted types and names every other file by the kind its creator sees", async () => {
    const png = new File(["a"], "front.png", { type: "image/png" });
    const jpeg = new File(["b"], "side.jpg", { type: "image/jpeg" });
    const gif = new File(["c"], "anim.gif", { type: "image/gif" });
    const svg = new File(["d"], "logo", { type: "image/svg+xml" });

    expect(await screenImageFiles([png, gif, jpeg, svg], references, decodes)).toEqual({
      accepted: [png, jpeg],
      refusals: [
        "anim.gif was not added: GIF files are not accepted. Choose a PNG or JPEG image.",
        "logo was not added: SVG files are not accepted. Choose a PNG or JPEG image.",
      ],
    });
  });

  it("words a refused file the same way for an uploaded dataset, with its own types", async () => {
    const notes = new File(["n"], "notes.txt", { type: "text/plain" });
    const webp = new File(["w"], "side.webp", { type: "image/webp" });

    expect(
      await screenImageFiles([notes, webp], { types: ["image/png", "image/jpeg", "image/webp"], label: "PNG, JPEG or WebP" }, decodes),
    ).toEqual({
      accepted: [webp],
      refusals: ["notes.txt was not added: TXT files are not accepted. Choose a PNG, JPEG or WebP image."],
    });
  });

  it("refuses a file of an accepted type that does not decode as an image", async () => {
    const real = new File(["a"], "front.png", { type: "image/png" });
    const broken = new File(["not an image"], "broken.png", { type: "image/png" });

    expect(await screenImageFiles([real, broken], references, async (file) => file !== broken)).toEqual({
      accepted: [real],
      refusals: ["broken.png was not added: it could not be read as an image."],
    });
  });
});
