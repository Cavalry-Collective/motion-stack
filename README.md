<img src="docs/assets/motion-stack-lockup-tile-1120.png" alt="Motion Stack" width="420">

# Motion Stack

[![CI](https://github.com/Cavalry-Collective/motion-stack/actions/workflows/ci.yml/badge.svg)](https://github.com/Cavalry-Collective/motion-stack/actions/workflows/ci.yml)
[![License: MIT](https://img.shields.io/badge/license-MIT-blue.svg)](LICENSE)

## Turn one photo into a LoRA.

Motion Stack is a collection of tools for creating image models. Its first app, LoRA Studio, turns one or more reference photos into a trained, tested LoRA and guides you through publishing it.

<img src="docs/assets/lora-studio-demo.gif" alt="LoRA Studio demo: a simulated, accelerated walkthrough from a single reference picture to a published LoRA on Civitai. A clock in the header, labelled Simulated · sped up, displays the estimated real-world time for each stage. The pictures come from a real run. Subject: the owner names the LoRA duck, keeps the suggested trigger word, selects Character and SDXL, and adds a cartoon duck in a purple cap. Dataset: the studio generates instructions, then pictures of the duck from different angles and distances appear in batches in a captioned grid. Train: training runs epoch by epoch using the SDXL base checkpoint, followed by four test renders. Review: the owner picks two renders for the listing. Publish: the owner downloads the model file, copies the listing, opens Civitai, pastes the model link back into the studio and saves it. The LoRA is marked as live on Civitai. The clock ends at approximately 18 minutes." width="600">

Each LoRA moves through four stages. The home screen lists all your LoRAs, and opening one takes you back to the furthest stage you've reached.

## Subject

Define what the LoRA should learn.

- **Name and trigger word.** The trigger word activates the learned concept in a prompt. Enter your own or let the studio suggest one.
- **Type.** Character is the primary type. Clothing, Expression, Pose, Camera angle, Object and Location are experimental.
- **Base model family.** Choose SDXL, Flux or Krea. This determines how your images are captioned: SDXL learns from Danbooru-style tags, while Flux and Krea learn from natural-language sentences.
- **Source.** Add up to four reference photos and let the studio build your dataset, or upload your existing training images.

## Dataset

Build and review your training dataset.

1. **Compose.** Choose how many images to generate and how they should vary across angles, framing, lighting and more.
2. **Instructions.** A language model writes one editing instruction per image, such as "Relight with soft window light from camera left." Edit individual instructions or regenerate them all with your own guidance.
3. **Generate.** Qwen-Image-Edit generates each image from your reference photos on a rented GPU.
4. **Review.** Open any image to edit its caption, regenerate it with additional instructions or remove it from the dataset.

The studio captions each image in the format your base model expects and adds the trigger word when training begins.

## Train

Train your LoRA and evaluate its results.

1. **Checkpoint.** Select a base model from your catalogue. Each row displays an estimated training time and the run's status.
2. **Training.** The studio sends your dataset to a rented GPU and displays the current epoch, training progress and estimated time remaining.
3. **Test renders.** Describe an image or write your own prompt, then compare renders at different LoRA weights side by side. You can also add a reference image to reproduce its pose and framing.

## Publish

Publish your LoRA to Civitai or Tensor.Art. Neither platform provides an upload API, so the studio prepares everything you need and guides you through the manual upload process.

1. Download the trained `.safetensors` file.
2. Copy the generated title, description, tags and example prompt.
3. Open the platform's upload page and upload your model.
4. Paste your published model's link back into the studio.

The LoRA is marked as published once a link has been added for either platform. Select **Duplicate as v2** to start the next version. The copy keeps the Subject stage: the name, trigger word, type, family, reference photos and any uploaded images. The dataset, training and publishing start again.

## Settings

| Section | Configuration |
|---|---|
| Generate dataset | Planner provider (Grok or Gemini), image-edit model, planning instructions and trigger-word instructions |
| Coverage axes | The variation axes and their values used by the planner for each type |
| Captions | What the captioner describes for each type |
| Model listing | The prompt used to generate model listings |
| Training | Default training parameters for each model family |
| Connections | API keys for RunPod, Civitai, Tensor.Art, Gemini and Grok, and RunPod endpoint IDs |
| Checkpoints | Available base models for training, grouped by family |
| Workers | Workers and worker limits for each GPU pool, with controls to purge queues or stop pools |
| Access | Studio password, authenticator app and recovery codes |
| Appearance | Light, dark or automatic theme, and English or Chinese language options |

## Get started

LoRA Studio runs on your own provider accounts. You pay each provider directly and only for what you use.

1. **Fork this repository.** Enable Actions on your fork and run the `worker-images` workflow. This builds the three GPU worker images and pushes them to GHCR as `ghcr.io/<owner>/motion-stack-lora-studio-<worker>:v1`. Make the packages public or provide RunPod with credentials to access your registry.
2. **Create a Neon Postgres database.** Run `DATABASE_URL=<direct connection string> pnpm migrate`. After the initial migration, CI applies new migrations on every push to `main` using the `NEON_DATABASE_URL_UNPOOLED` repository secret.
3. **Create three RunPod Serverless endpoints**, one for each worker image: `qwen-image-edit`, `lora-train` and `preview-render`. Follow the settings in [Create the endpoints](apps/lora-studio/workers/README.md#create-the-endpoints) and set `HF_TOKEN` on each template. The FLUX model weights are gated on Hugging Face.
4. **Create two Vercel projects from your fork.**
   - Backend: Set the Root Directory to `apps/lora-studio/api` and connect a Vercel Blob store.
   - Frontend: Set the Root Directory to `apps/lora-studio/web` and point the `/api` rewrite in [`vercel.json`](apps/lora-studio/web/vercel.json) to your backend's URL.
5. **Configure the backend's environment variables.** [`.env.example`](.env.example) lists and explains each variable. At a minimum, you need `DATABASE_URL`, `SESSION_SECRET`, `APP_BASE_URL`, `TRUST_PROXY=true` and the three endpoint IDs. Add your API keys here or later in Settings.
6. **Open the frontend.** Set your studio password, then scan the code with an authenticator app.

To try LoRA Studio locally without a GPU or API keys, follow [RUNNING.md](apps/lora-studio/RUNNING.md). Test mode replaces RunPod, the language models and Blob storage with local stubs. Run `pnpm seed` to populate the studio with a completed sample LoRA.

## Requirements

- Node.js 22 and pnpm 9
- Docker for the local Postgres database
- Accounts with Vercel, Neon, RunPod and Hugging Face
- An API key for Gemini or Grok (xAI)
- A Civitai or Tensor.Art account for publishing

## Costs

- Image generation, training and test renders run on RunPod Serverless, billed per second of GPU time.
- Dataset planning, image captioning and listing generation use Gemini or Grok.
- The studio itself runs on Vercel and Neon.
- Workers download model weights at startup, so the first job after a period of inactivity takes longer to start. The image-edit model is approximately 70 GB.

## Security

LoRA Studio is designed for a single owner and uses password authentication with an authenticator app and one-time recovery codes. Provider API keys saved in Settings are encrypted using a key derived from `SESSION_SECRET`.

Worker images contain only code. Each job carries its own upload tokens, so no job-specific secrets are stored in worker images or on endpoints.

[SECURITY.md](SECURITY.md) describes the security checks performed by CI and how to report vulnerabilities.

## Contribute

Motion Stack is open source and under active development. Breaking changes are to be expected.

- [Suggest an idea or report a bug](https://github.com/Cavalry-Collective/motion-stack/issues)
- [Read the contribution guide](CONTRIBUTING.md)
- [Report a security issue](SECURITY.md)

---

Built by [DeyangChan](https://github.com/DeyangChan) and released by [Cavalry Collective](https://cavalry.sg). Licensed under the [MIT License](LICENSE).
