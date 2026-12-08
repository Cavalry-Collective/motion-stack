# preview-render — a batch of t2i previews (SDXL and FLUX families) for one LoRA.
#
# Build from the apps/lora-studio/workers/ directory so the shared package is in context:
#   docker build -f preview-render/Dockerfile -t <registry>/lora-studio-preview-render:1 .
#
# Expected image size: ~10 GB without the model bake; +7 GB with SDXL base; +34 GB with
# FLUX.1-Krea-dev as well. Target GPU: 24 GB for SDXL-only, the 48 GB class (~44.4 GiB
# usable) once FLUX is baked in — and there FLUX parks its 9.5 GB T5 in host RAM so
# denoising has room. See `plan_load` in handler.py.

FROM runpod/pytorch:1.1.0-cu1281-torch291-ubuntu2404

# Identifies exactly which image revision served a job in its progress trail (see
# lorastudio_common.ProgressReporter "start" post) — deployed workers have come back
# COMPLETED with no output and no visible logs, so knowing the revision matters.
ARG GIT_SHA=dev

# PYTORCH_CUDA_ALLOC_CONF: the sibling qwen-image-edit worker died at infer with
# "5.96 GiB reserved but unallocated" — the caching allocator holding a sixth of the
# card in slices too small to reuse. PyTorch's CUDA notes describe that failure ("the
# allocator will partially fill up all of these segments leaving unusable free slices of
# memory at the end of these segments") and offer expandable segments as the fix: rather
# than one segment per allocation, "it tries to make one segment (per stream) that grows
# as necessary". Set here too — FLUX runs on the same card with less margin.
# https://docs.pytorch.org/docs/stable/notes/cuda.html
ENV PYTHONUNBUFFERED=1 \
    PIP_NO_CACHE_DIR=1 \
    PYTHONPATH=/common \
    HF_HOME=/root/.cache/huggingface \
    HF_HUB_ENABLE_HF_TRANSFER=1 \
    PYTORCH_CUDA_ALLOC_CONF=expandable_segments:True \
    GIT_SHA=$GIT_SHA

WORKDIR /

COPY preview-render/requirements.txt /requirements.txt
# The base image ships a distutils-installed cryptography (no RECORD file), which
# pip cannot uninstall when the runpod SDK chain needs a newer one — replace it
# up front so the resolver never attempts the uninstall.
RUN pip install --no-cache-dir --ignore-installed cryptography

RUN pip install --no-cache-dir -r /requirements.txt hf_transfer

# Model weights are NEVER baked into this image. The base checkpoints (SDXL, and the
# gated black-forest-labs/FLUX.1-Krea-dev) are fetched at runtime into HF_HOME, which
# points at this worker's own container disk — so the gated FLUX token is a runtime env
# var, not a build secret. No endpoint mounts a network volume any more, because mounting
# one pins the endpoint to a single datacenter and that pin is what left this endpoint
# unable to rent a GPU at all (specs/008). Each cold worker therefore re-downloads; that
# cost is measured and accepted. `test_no_dockerfile_bakes_model_weights` enforces this.
# Do not add a snapshot_download/hf_hub_download build step here.

COPY common /common
COPY preview-render/handler.py /handler.py

CMD ["python", "-u", "/handler.py"]
