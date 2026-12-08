// Idempotent, non-production dev seed (apps/lora-studio/db/CLAUDE.md "Local dev & seed").
//
// It plants one **finished** workflow — every step from Start through Deliver already
// done — because the wizard only goes forward: a workflow sitting on Plan cannot open
// Preview or Deliver, so those screens are otherwise unreachable without paying for a
// real GPU run. This gives them something to render.
//
// Everything here is fabricated and says so in the data: the workflow is named
// "(sample)", the trained weights are placeholder bytes, and the published URL points at
// example.com. Re-running replaces the sample and leaves every other workflow alone.

import { randomUUID } from "node:crypto";
import { mkdir, writeFile } from "node:fs/promises";
import { dirname, join, sep } from "node:path";
import { tmpdir } from "node:os";

import pg from "pg";

const DATABASE_URL = process.env.DATABASE_URL;
if (!DATABASE_URL) {
  console.error("apps/lora-studio/db/seed-dev.js: DATABASE_URL is not set.");
  process.exit(1);
}

// Mirrors the backend's own default (apps/lora-studio/api/src/shared/aspects/env.js).
const STORAGE_DIR = process.env.LOCAL_STORAGE_DIR || join(tmpdir(), "lora-studio-storage");

/** The sample's own id, so a re-run replaces it rather than adding another. */
const WORKFLOW_ID = "5a3e0d64-9f2b-4c81-b0e7-1c9d2f6a4e10";
const SAMPLE_NAME = "Mei — character v1 (sample)";
const TRIGGER = "me1char";

const SLOTS = [
  ["three-quarter left", "Turn her head three-quarters to her left, eyes to camera."],
  ["profile right", "Full profile facing right, neutral expression."],
  ["looking up", "Tilt the chin up slightly, gaze above the lens."],
  ["soft smile", "Relax the mouth into a closed, soft smile."],
  ["overhead light", "Relight from directly above, short shadows."],
  ["window light", "Relight with soft window light from camera left."],
  ["close crop", "Crop tight from the collarbone up."],
  ["wide framing", "Pull back to a half-body framing, plain backdrop."],
  ["hair back", "Tie the hair back, keep the hairline visible."],
  ["side lean", "Lean the torso slightly to camera right."],
  ["low angle", "Drop the camera below eye line, looking up."],
  ["neutral base", "Straight-on, neutral expression, even light."],
];

/**
 * An SVG rather than a raster placeholder: it is legible in a diff, needs no image
 * library, and the storage adapter serves whatever content type its sidecar declares.
 */
function placeholderSvg(label, hue) {
  return `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 512 512" width="512" height="512">
  <rect width="512" height="512" fill="hsl(${hue} 45% 88%)"/>
  <circle cx="256" cy="210" r="96" fill="hsl(${hue} 40% 74%)"/>
  <rect x="120" y="330" width="272" height="150" rx="24" fill="hsl(${hue} 40% 74%)"/>
  <text x="256" y="470" text-anchor="middle" font-family="system-ui,sans-serif"
        font-size="26" fill="hsl(${hue} 30% 34%)">${label}</text>
</svg>`;
}

/** Writes a file plus the `.meta.json` sidecar the local-dir adapter reads for its type. */
async function putFile(pathname, body, contentType) {
  const full = join(STORAGE_DIR, ...pathname.split("/"));
  if (!full.startsWith(STORAGE_DIR + sep)) {
    throw new Error(`refusing to write outside the storage directory: ${pathname}`);
  }
  await mkdir(dirname(full), { recursive: true });
  await writeFile(full, body);
  await writeFile(`${full}.meta.json`, JSON.stringify({ contentType }));
  return pathname;
}

const client = new pg.Client({ connectionString: DATABASE_URL });
await client.connect();

try {
  await client.query("BEGIN");

  // Replace, don't accumulate. Every child table cascades from the workflow row.
  await client.query("DELETE FROM workflows WHERE id = $1", [WORKFLOW_ID]);

  await client.query(
    `INSERT INTO workflows (id, name, trigger_word, type, source_mode, current_step, description)
     VALUES ($1, $2, $3, 'character', 'dataset_expand', 'deliver', $4)`,
    [WORKFLOW_ID, SAMPLE_NAME, TRIGGER, "Seeded sample. Every step is already complete."],
  );

  const referenceIds = [];
  for (const [index, label] of ["front", "three-quarter", "profile"].entries()) {
    const id = randomUUID();
    const pathname = await putFile(
      `workflows/${WORKFLOW_ID}/references/${id}.svg`,
      placeholderSvg(`reference · ${label}`, 265),
      "image/svg+xml",
    );
    await client.query(
      `INSERT INTO "references" (id, workflow_id, position, pathname, label, created_at, updated_at)
       VALUES ($1, $2, $3, $4, $5, now(), now())`,
      [id, WORKFLOW_ID, index + 1, pathname, label],
    );
    referenceIds.push(id);
  }

  await client.query(
    `INSERT INTO plans (id, workflow_id, model, axes, image_count, slots, generated_at, created_at, updated_at)
     VALUES ($1, $2, 'gemini-2.5-flash', $3, $4, $5, now(), now(), now())`,
    [
      randomUUID(),
      WORKFLOW_ID,
      JSON.stringify([
        { name: "angle", values: ["three-quarter", "profile", "front"] },
        { name: "light", values: ["overhead", "window"] },
      ]),
      SLOTS.length,
      JSON.stringify(
        SLOTS.map(([label, instruction], index) => ({
          slot_id: `slot-${index + 1}`,
          label,
          instruction,
          hand_edited: index === 3,
        })),
      ),
    ],
  );

  // The dataset: every image generated, every one captioned.
  for (const [index, [label, instruction]] of SLOTS.entries()) {
    const itemId = randomUUID();
    const versionId = randomUUID();
    const pathname = await putFile(
      `workflows/${WORKFLOW_ID}/items/${versionId}.svg`,
      placeholderSvg(`${index + 1}. ${label}`, 200 + index * 12),
      "image/svg+xml",
    );

    // The item and its version reference each other, so the pointer is set last.
    await client.query(
      `INSERT INTO dataset_items
         (id, workflow_id, slot_id, label, instruction, caption, tags, source_reference_id,
          status, caption_edited, created_at, updated_at)
       VALUES ($1, $2, $3, $4, $5, $6, $7, $8, 'generated', $9, now(), now())`,
      [
        itemId,
        WORKFLOW_ID,
        `slot-${index + 1}`,
        label,
        instruction,
        `${TRIGGER}, ${label}, studio portrait, even lighting`,
        JSON.stringify([TRIGGER, label.split(" ")[0]]),
        referenceIds[index % referenceIds.length],
        index === 3,
      ],
    );
    await client.query(
      `INSERT INTO item_versions (id, item_id, pathname, seed, params, created_at, updated_at)
       VALUES ($1, $2, $3, $4, $5, now(), now())`,
      [versionId, itemId, pathname, 100_000 + index, JSON.stringify({ cfg: 4.0, steps: 28 })],
    );
    await client.query("UPDATE dataset_items SET current_version_id = $1 WHERE id = $2", [
      versionId,
      itemId,
    ]);
  }

  // Two targets, each with a finished run — one LoRA per architecture.
  const targets = [
    {
      family: "sdxl",
      checkpointId: "sdxl-1.0",
      display: "SDXL 1.0",
      suffix: "sdxl",
      params: { epochs: 10, repeats: 8, lr: 1e-4, network_dim: 32, alpha: 16, resolution: 1024,
                batch_size: 2, scheduler: "cosine", optimizer: "adamw8bit", precision: "bf16", save_every: 2 },
    },
    {
      family: "krea",
      checkpointId: "flux-1-krea-dev",
      display: "FLUX.1 Krea dev",
      suffix: "flux-krea",
      params: { epochs: 8, repeats: 6, lr: 5e-5, network_dim: 16, alpha: 16, resolution: 1024,
                batch_size: 1, scheduler: "constant", optimizer: "adamw8bit", precision: "bf16", save_every: 2 },
    },
  ];

  const targetIds = [];
  for (const target of targets) {
    const targetId = randomUUID();
    const outputName = `${TRIGGER}_character_v1_${target.suffix}`;
    const safetensors = await putFile(
      `workflows/${WORKFLOW_ID}/runs/${outputName}.safetensors`,
      Buffer.from(`placeholder weights for ${outputName}\n`),
      "application/octet-stream",
    );

    await client.query(
      `INSERT INTO training_targets
         (id, workflow_id, family, checkpoint_id, checkpoint_display, params, output_name, created_at, updated_at)
       VALUES ($1, $2, $3, $4, $5, $6, $7, now(), now())`,
      [targetId, WORKFLOW_ID, target.family, target.checkpointId, target.display,
       JSON.stringify(target.params), outputName],
    );

    await client.query(
      `INSERT INTO runs (id, target_id, run_number, status, progress, files, created_at, updated_at)
       VALUES ($1, $2, 1, 'succeeded', $3, $4, now(), now())`,
      [
        randomUUID(),
        targetId,
        JSON.stringify({ epoch: target.params.epochs, total: target.params.epochs, loss: 0.081 }),
        JSON.stringify([{ name: `${outputName}.safetensors`, pathname: safetensors, epoch: null }]),
      ],
    );
    targetIds.push(targetId);
  }

  // A finished weight sweep, so Preview has renders. The shapes here are the worker's
  // own: `request.renders[]` in, `results.renders[]` back, one entry per render
  // (preview/service/list-previews.js adds the URL on read).
  const sweepPrompt = `${TRIGGER}, portrait, soft window light`;
  const weights = [0.6, 0.8, 1.0];
  const renders = [];
  for (const weight of weights) {
    renders.push({
      pathname: await putFile(
        `workflows/${WORKFLOW_ID}/previews/${randomUUID()}.svg`,
        placeholderSvg(`preview · weight ${weight}`, 150),
        "image/svg+xml",
      ),
      seed: 424242,
      lora_weight: weight,
    });
  }
  await client.query(
    `INSERT INTO preview_batches (id, workflow_id, target_id, request, results, status, created_at, updated_at)
     VALUES ($1, $2, $3, $4, $5, 'succeeded', now(), now())`,
    [
      randomUUID(),
      WORKFLOW_ID,
      targetIds[0],
      JSON.stringify({
        renders: weights.map((weight) => ({
          prompt: sweepPrompt,
          lora_weight: weight,
          seed: 424242,
          cfg: 5,
          steps: 30,
          width: 1024,
          height: 1024,
          sampler: "dpmpp_2m",
        })),
      }),
      JSON.stringify({ renders, timings: { total: 42.5 } }),
    ],
  );

  await client.query(
    `INSERT INTO publishes (id, workflow_id, destination, listing, status, remote_url, created_at, updated_at)
     VALUES ($1, $2, 'civitai', $3, 'succeeded', $4, now(), now())`,
    [
      randomUUID(),
      WORKFLOW_ID,
      JSON.stringify({
        name: "Mei — character v1",
        description: "Seeded sample listing. Not a real publication.",
        tags: ["character", "portrait", TRIGGER],
        nsfw: false,
      }),
      "https://example.com/sample-listing",
    ],
  );

  await client.query("COMMIT");
  console.log(`apps/lora-studio/db/seed-dev.js: seeded "${SAMPLE_NAME}" — complete through Deliver.`);
  console.log(`  workflow  /w/${WORKFLOW_ID}`);
  console.log(`  files     ${STORAGE_DIR}`);
} catch (cause) {
  await client.query("ROLLBACK");
  throw cause;
} finally {
  await client.end();
}
