# Spike: from an idea to a finished AI film

To decide what Motion Stack should build after LoRA Studio, this spike maps the full journey from an idea to a finished film. It covers where trained LoRAs fit, which video models suit them, and what to build first.

Status: research finished, no test renders run. Prices and rankings were read on 31 December 2026 and change often.

## Recommendation

1. **Work from stills.** Make and approve one still image per shot, then animate it. LoRAs control the still. The video model only adds motion and sound.
2. **Build a Scene tool first.** It is the "remixer": pick several trained LoRAs, set a strength for each, write a prompt, and keep the best image.
3. **Rent the video model through an API.** Do not host one yet. The leading models change monthly, and most of them are closed.
4. **Edit in an existing video editor.** Export numbered clips and a shot list. Do not build a timeline.
5. **Keep SDXL, Flux and Krea all open.** The films are non-commercial. Check the licence again before a film earns money.

## Decisions

- **The films are non-commercial.** Flux and Krea stay available. Ad revenue, sponsorship or paid work would reopen the licence question.
- **Characters are realistic.** Prefer video models that accept realistic AI faces. Seedance is unlikely to suit.
- **Films are vertical, 9:16.** Render every still in that shape.
- **No test renders for now.** The model choice and the second-character route stay unproven.

## How AI video generation works

- A video model starts from noise and removes it step by step, like an image model. It works on all frames of a clip together, which keeps motion coherent inside the clip.
- The model remembers nothing between clips. A character stays the same across shots only if every shot receives the same references.
- Clips are short. Current limits run from about 5 to 30 seconds, so a film is many clips cut together.
- There are four common ways to control a clip:

| Input | What it controls | Use it for |
|---|---|---|
| Text only | Everything, loosely | Exploring, establishing shots |
| Start frame | The exact opening image | Most shots |
| Start and end frame | Where the shot begins and lands | Planned moves, transitions |
| Reference images | Who and what appears | Characters across many shots |

- Newer models also generate dialogue, effects and ambient sound with the picture.

## The journey

| Step | What happens | Output | Today in Motion Stack |
|---|---|---|---|
| 1. Idea | Write a one-line premise and about five story beats | Outline | Nothing |
| 2. Script and shot list | Split the story into shots, with one action and one camera move each | Shot list | Nothing |
| 3. Cast and look | Train or choose LoRAs for characters, clothing, places and style | LoRAs | **LoRA Studio** |
| 4. Scene stills | Stack LoRAs and render one approved still per shot | Storyboard | Test renders, one LoRA at a time |
| 5. Clips | Animate each still, make several takes, keep the best | Clips | Nothing |
| 6. Sound | Add dialogue, effects and music | Audio tracks | Nothing |
| 7. Edit | Cut, grade, subtitle and export | Film | Leave to an editor |
| 8. Publish | Label the film as AI-made where required | Published film | Nothing |

Guides by AI film tool makers broadly agree on this order [1][2]. Approving stills first saves money, because a wrong face costs one image instead of one clip.

## What the remixer can and cannot do

Civitai's Remix button fills the generator with whatever settings the original image recorded [3]. The user then changes the prompt or adds LoRAs.

**What works**

- The image library behind our render worker can load several LoRAs and set a strength for each [4].
- Our `preview-render` worker loads one LoRA per job. Stacking needs a list of LoRAs in its input contract, and a matching change in the API and web app.

**Limits to design around**

- **Every LoRA in a stack must share a family.** An SDXL LoRA does not load on Flux.
- **Image LoRAs do not load into video models.** Wan and LTX need LoRAs trained for them. This is why the still carries the look.
- **Two character LoRAs in one image blend their faces.** Strength settings do not say which person is which. One paper measured plain stacking on FLUX and kept both characters in only 1.7% of images [5].

**Proposed way around the last limit**

1. Stack one character LoRA with clothing, style or location LoRAs.
2. Add the second character in an edit pass with Qwen-Image-Edit, which accepts several reference images and already runs in LoRA Studio.

This route is untested. It is the most important question for the test renders.

## Video model options

| Option | Why consider it | Limits | Listed price |
|---|---|---|---|
| Gemini Omni 1.2 Flash | 3 to 15 seconds, native audio, first and last frame, 6 reference images. LoRA Studio already supports a Gemini key [6][7] | No audio upload. Invisible watermark. 1080p is upscaled from a lower resolution | About $0.07 a second at 720p |
| Kling 4.0 | 3 to 30 seconds, up to 15 references. Sound is always on [8] | Separate account and prepaid packs | $0.235 a second at 1080p |
| Kling 4.5 Preview | First on the image-to-video ranking [9] | Preview release | $14.76 a minute |
| Seedance 2.6 | Second on the ranking [9] | Highest price here. ByteDance's filter for 2.0 and 2.5 is reported to reject realistic AI faces too [10] | $37.32 a minute |
| Wan 3.0 | Up to 30 seconds. Accepts text, images, audio and video [11] | Weights are not released | $0.10 a second at 720p |
| Wan 2.2 on RunPod's hosted endpoint | Open model, Apache 2.0, accepts Wan LoRAs, uses our existing provider [12][13] | Silent. An older model | $0.35 for 5 seconds at 720p |
| LTX-2.5, self-hosted | Open weights, sound, trainable [14] | Free below $10M annual revenue. We would run the GPUs | GPU time |

**Best fit for the first build:** Gemini Omni Flash for everyday shots, with a Kling model as the quality comparison. The test renders should confirm or overturn this.

**Video LoRAs come later.** Consider training Wan or LTX LoRAs only if faces drift during clips that started from a good still.

## What a film might cost

This example is a 3-minute film with 30 shots of 6 seconds. It assumes three takes per shot, so 9 minutes of generated video. The three-take figure is an assumption, and the tests should replace it.

| Model | Video cost |
|---|---|
| Gemini Omni 1.2 Flash, 720p | About $38 |
| Wan 2.2 with LoRA, 720p, silent | About $38 |
| Wan 3.0, 720p | About $54 |
| Kling 4.0, 1080p | About $127 |
| Kling 4.5 Preview | About $133 |
| Seedance 2.6 | About $336 |

Stills, voice and music are extra.

## Licences

This is a reading of the published terms, not legal advice.

- **Flux and Krea checkpoints.** The FLUX [dev] licence allows commercial use of images, but limits running the model to non-commercial purposes, which exclude revenue-generating activity [15]. The planned non-commercial films appear to fit. A film made to earn money probably needs a paid licence. Black Forest Labs' current self-service plans do not mention FLUX.1 [dev] or Krea, so ask their sales team [16].
- **SDXL.** Secondary sources say the base model allows commercial use, with some banned uses. Fine-tuned checkpoints can carry their own terms.
- **Qwen-Image-Edit 2511.** Secondary sources list it as Apache 2.0.
- **Disclosure.** YouTube and TikTok require labels on realistic AI content, and the EU AI Act's transparency rules have applied since August 2026 [2]. Check the rules for each platform before publishing.

## First slice to specify

**Goal:** a creator picks several trained LoRAs and gets a scene still worth animating.

- **P1, Scene stills.** Pick LoRAs from one family, set each strength, write a prompt, render a few options, and keep one.
- **P1, Remix.** Reopen any still with its LoRAs, strengths, prompt and seed filled in.
- **P2, Animate.** Send a kept still to one video model with a motion prompt, and keep the best take.
- **P2, Second character.** Add another person with an edit pass.
- **P3, Shot list.** Group stills and clips by shot, in film order, and export them.

Out of scope: a timeline editor, music generation, hosting a video model, and training video LoRAs.

## Test renders, on hold

These answer the questions that research cannot. None has been run, and each needs approval before any spending.

| Test | Question | What to run | Expected cost |
|---|---|---|---|
| A. Motion | Which video model keeps the character's face? | Two existing LoRA renders as start frames, one action shot and one speaking shot. Two takes each, 5 seconds, on three models | About $12 |
| B. Stacking | How many LoRAs work together, and does the edit pass keep two faces? | One, two and three LoRAs on one seed, then a second character added by edit | GPU time, to be measured |

- Test A is 4 clips per model: Wan 2.2 at $1.40, Gemini Omni Flash at $1.40, and Kling 4.0 at $4.70. Kling's smallest trial pack costs $9 [8].
- Test B needs a throwaway script on a rented GPU, because the worker loads one LoRA.
- Suggested limit for both tests: $20. Stop when it is reached.
- Judge each clip on face match, motion, sound and usable seconds.

## Open questions

1. How much dialogue is there? Speaking shots narrow the choice of model.
2. Which video model keeps a realistic face best? Test A answers this.
3. Does the edit pass keep two characters distinct? Test B answers this.

## Confidence

- **Checked on the maker's own page:** Gemini, Wan 2.2, Wan 3.0, LTX-2.5, the RunPod price, the FLUX licence and the ranking.
- **Third-party sources only:** Kling prices and limits, the Seedance face filter, the SDXL and Qwen licences, and the disclosure rules.
- **Read from the code:** the one-LoRA limit in `preview-render`.
- **Read in search results only:** the multi-LoRA library documentation and the paper on blended characters.

## Sources

1. CinemaDrop, how to make an AI short film: https://www.cinemadrop.com/blog/how-to-make-an-ai-short-film
2. ShortFling, how AI short dramas are made: https://shortfling.com/guides/how-ai-short-dramas-are-made
3. Civitai, on-site generator guide: https://education.civitai.com/using-civitai-the-on-site-image-generator/
4. Diffusers, LoRA inference: https://huggingface.co/docs/diffusers/tutorials/using_peft_for_inference
5. MORE, multi-subject composition: https://arxiv.org/pdf/2611.21077
6. Gemini Omni documentation: https://aistudio.google.com/docs/omni
7. Gemini API pricing: https://aistudio.google.com/docs/pricing
8. GenMagic, Kling API guide: https://genmagic.co/blog/kling-api
9. Artificial Analysis, image-to-video ranking: https://artificialanalysis.ai/video/leaderboard/image-to-video
10. GenMagic, Seedance API guide: https://genmagic.co/blog/seedance-2-0-api
11. Alibaba Cloud, Wan 3.0: https://www.alibabacloud.com/blog/wan3-0-30-second-ai-video-generation-from-any-input_603452
12. Wan 2.2 repository: https://github.com/Wan-Video/Wan2.2
13. RunPod, Wan 2.2 with LoRA: https://docs.runpod.io/public-endpoints/models/wan-2-2-i2v-lora
14. LTX-2.5 model card: https://huggingface.co/Lightricks/LTX-2.5
15. FLUX [dev] licence: https://bfl.ai/legal/non-commercial-license-terms
16. Black Forest Labs licensing: https://bfl.ai/licensing
