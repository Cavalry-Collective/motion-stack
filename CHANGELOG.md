# Changelog

What changed in each release of Motion Stack, newest first. Versions follow
[semantic versioning](https://semver.org).

## 1.0.0 — 2026-12-06

The first public release. It contains one app, LoRA Studio.

**Added**

- **LoRA Studio.** A self-hosted web studio that turns a few reference photos
  into a trained, tested LoRA. Each LoRA moves through four stages: Subject,
  Dataset, Train and Publish.
- **Subject.** Name the LoRA and choose its trigger word, type and base model
  family: SDXL, Flux or Krea. Start from up to four reference photos, or upload
  a dataset you already have. Character is the main type; Clothing,
  Expression, Pose, Camera angle, Object and Location are experimental.
- **Dataset.** A planner writes one edit instruction per image, and
  Qwen-Image-Edit on RunPod Serverless generates each image from your photos.
  Refine, regenerate, retry or remove any image. Captions follow the base
  model family: Danbooru-style tags for SDXL, plain sentences for Flux and
  Krea.
- **Train.** Pick a checkpoint and train on RunPod Serverless, with progress by
  epoch and time left. Then render test images at different LoRA weights, each
  labelled with its seed and weight.
- **Publish.** Download the trained file, edit a drafted listing, and post it
  to Civitai or Tensor.Art with a guided hand-off. The studio keeps each
  model's link. Duplicate a LoRA to start its next version.
- **Settings.** Planner and caption instructions, coverage axes, training
  defaults, the listing prompt, API keys with a test for each, the RunPod
  endpoints, a checkpoint catalogue per family, worker controls for each GPU
  pool, the studio password, and theme and language.
- **Sign-in.** One studio password plus an authenticator app, with one-time
  recovery codes. Provider keys are encrypted at rest.
- **Self-hosting.** The frontend and API deploy to Vercel, with Neon Postgres
  and Vercel Blob. The three GPU workers build to GHCR and fetch model weights
  when they start. Gemini or Grok handles planning, captions and listings.
- **Test mode.** Runs the whole studio on a laptop with stubs in place of
  RunPod, the language models and Blob storage, at no cost. A seed script adds
  a finished sample LoRA.
- **English and Chinese** interface, with light and dark themes.
