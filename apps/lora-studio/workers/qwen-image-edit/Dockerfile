# qwen-image-edit — one instruction edit per job (dataset items and refines).
#
# Build from the apps/lora-studio/workers/ directory so the shared package is in context:
#   docker build -f qwen-image-edit/Dockerfile -t <registry>/lora-studio-qwen-image-edit:1 .
#
# Expected image size: ~10 GB. Weights are never in the image (see below); Qwen-Image-Edit
# -2511 is a 20B transformer plus the Qwen2.5-VL-7B text encoder, ~70 GB of bf16 on the
# Hub, and it lives on the network volume.
# Target GPU: the 48 GB class (A40/L40S), which reports ~44.4 GiB usable. Only the fp8
# transformer and the VAE live on the card (~20.7 GiB); the text encoder is parked in
# host RAM so denoising has room — see `plan_load` in handler.py for the arithmetic and
# the two live OOMs behind it.

# RunPod's CUDA 12.8.1 + torch 2.9.1 base (hub.docker.com/r/runpod/pytorch). Torch ships
# with the base, so requirements.txt deliberately does not pin it.
FROM runpod/pytorch:1.1.0-cu1281-torch291-ubuntu2404

# Identifies exactly which image revision served a job in its progress trail (see
# lorastudio_common.ProgressReporter "start" post) — deployed workers have come back
# COMPLETED with no output and no visible logs, so knowing the revision matters.
ARG GIT_SHA=dev

# PYTORCH_CUDA_ALLOC_CONF: a live worker died at infer with "377 MiB free; 37.56 GiB
# allocated by PyTorch, 5.96 GiB reserved but unallocated" — nearly 6 GiB of the card
# held by the caching allocator in slices too small to reuse. PyTorch's CUDA notes
# describe this exact failure ("the allocator will partially fill up all of these
# segments leaving unusable free slices of memory at the end of these segments") and
# offer expandable segments as the fix: rather than one segment per allocation, "it
# tries to make one segment (per stream) that grows as necessary".
# https://docs.pytorch.org/docs/stable/notes/cuda.html
ENV PYTHONUNBUFFERED=1 \
    PIP_NO_CACHE_DIR=1 \
    PYTHONPATH=/common \
    HF_HOME=/root/.cache/huggingface \
    HF_HUB_ENABLE_HF_TRANSFER=1 \
    PYTORCH_CUDA_ALLOC_CONF=expandable_segments:True \
    GIT_SHA=$GIT_SHA

WORKDIR /

COPY qwen-image-edit/requirements.txt /requirements.txt
# The base image ships a distutils-installed cryptography (no RECORD file), which
# pip cannot uninstall when the runpod SDK chain needs a newer one — replace it
# up front so the resolver never attempts the uninstall.
RUN pip install --no-cache-dir --ignore-installed cryptography

RUN pip install --no-cache-dir -r /requirements.txt hf_transfer

# Model weights are NEVER baked into this image. They are fetched at runtime into
# HF_HOME, which points at this worker's own container disk — no endpoint mounts a network
# volume any more, because mounting one pins the endpoint to a single datacenter and that
# pin is what stalled this endpoint's queue (specs/007). Each cold worker re-downloads;
# that cost is measured and accepted. `test_no_dockerfile_bakes_model_weights` enforces
# this. Do not add a snapshot_download/hf_hub_download build step here.

COPY common /common
COPY qwen-image-edit/handler.py /handler.py

# -u keeps handler logs streaming into the RunPod console instead of sitting in a buffer.
CMD ["python", "-u", "/handler.py"]
