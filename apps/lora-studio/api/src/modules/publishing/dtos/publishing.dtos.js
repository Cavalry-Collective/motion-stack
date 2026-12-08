import { z } from "zod";

import { DESTINATIONS } from "../domain/publisher-port.js";

// The listing the user edited on the Deliver screen, sent back as-is. It is validated
// rather than trusted: it reaches the publisher adapters, which are integrations
// (apps/lora-studio/api/CLAUDE.md "Integrations": validate structure before sending anything).
export const listingSchema = z
  .object({
    name: z.string().min(1).max(200),
    description: z.string().max(20000).default(""),
    tags: z.array(z.string().min(1).max(50)).max(30).default([]),
    recommended: z
      .object({
        weight_range: z.string().min(1).max(20),
        steps: z.number().int().min(1).max(200),
        cfg: z.number().min(0).max(30),
        sampler: z.string().min(1).max(60),
      })
      .strict(),
    example_prompts: z.array(z.string().min(1).max(2000)).max(12).default([]),
    trigger_word: z.string().max(100).nullable().optional(),
  })
  .strict();

/** The `:destination` segment of the publishes routes. */
export const destinationParamSchema = z.enum(DESTINATIONS);

/** PUT /workflows/:id/publishes/:destination — the published model's page, pasted back. */
export const recordPublishSchema = z
  .object({
    remote_url: z.string().trim().min(1).max(2000),
    listing: listingSchema.partial().optional(),
  })
  .strict();

export const publishSchema = z
  .object({
    destinations: z.array(z.enum(DESTINATIONS)).min(1),
    listing: listingSchema,
    nsfw: z.boolean().default(false),
  })
  .strict();
