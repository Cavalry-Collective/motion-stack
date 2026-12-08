# lora-train — one LoRA per job, trained with ostris/ai-toolkit.
#
# Build from the apps/lora-studio/workers/ directory so the shared package is in context:
#   docker build -f lora-train/Dockerfile -t <registry>/lora-studio-lora-train:1 .
#
# Expected image size: ~15 GB without the model bake; +7 GB with SDXL base; +34 GB with
# FLUX.1-Krea-dev as well. Target GPU: 24 GB for SDXL LoRA, 48 GB for FLUX LoRA
# (ai-toolkit's own FLUX config quantises to fit 24 GB but trains far slower).

FROM runpod/pytorch:1.1.0-cu1281-torch291-ubuntu2404

# Identifies exactly which image revision served a job in its progress trail (see
# lorastudio_common.ProgressReporter "start" post) — deployed workers have come back
# COMPLETED with no output and no visible logs, so knowing the revision matters.
ARG GIT_SHA=dev

ENV PYTHONUNBUFFERED=1 \
    PIP_NO_CACHE_DIR=1 \
    PYTHONPATH=/common \
    HF_HOME=/root/.cache/huggingface \
    HF_HUB_ENABLE_HF_TRANSFER=1 \
    AI_TOOLKIT_DIR=/ai-toolkit \
    GIT_SHA=$GIT_SHA

WORKDIR /

RUN apt-get update && apt-get install -y --no-install-recommends git \
    && rm -rf /var/lib/apt/lists/*

# The trainer is pinned to a commit: ai-toolkit moves fast and its config keys are the
# contract `build_config` writes against.
ARG AI_TOOLKIT_REF=0e1784176708e351ae664002a53baa585b5949fb
RUN git clone https://github.com/ostris/ai-toolkit.git /ai-toolkit \
    && git -C /ai-toolkit checkout "$AI_TOOLKIT_REF" \
    && git -C /ai-toolkit submodule update --init --recursive \
    && pip install --no-cache-dir -r /ai-toolkit/requirements.txt

COPY lora-train/requirements.txt /requirements.txt
# The base image ships a distutils-installed cryptography (no RECORD file), which
# pip cannot uninstall when the runpod SDK chain needs a newer one — replace it
# up front so the resolver never attempts the uninstall.
RUN pip install --no-cache-dir --ignore-installed cryptography

RUN pip install --no-cache-dir -r /requirements.txt hf_transfer

# Fail the build, not a paid GPU job, when the dependency set breaks ai-toolkit's
# import chain (torchaudio 2.9.1 once downgraded torch itself; transformers then
# couldn't import T5EncoderModel). This is the exact chain run.py executes.
RUN cd /ai-toolkit && python -c "from toolkit.job import get_job" \
    && python -c "import torchaudio" \
    && python -c "import torch; assert torch.__version__.startswith('2.12.'), torch.__version__"

# Model weights are NEVER baked into this image. Base checkpoints are fetched at runtime
# into HF_HOME, which points at this worker's own container disk — no endpoint mounts a
# network volume any more, because mounting one pins the endpoint to a single datacenter
# and that pin is what left an endpoint unable to rent a GPU at all (specs/008). Each cold
# worker therefore re-downloads; that cost is measured and accepted. Jobs may also pass
# base_checkpoint.url. `test_no_dockerfile_bakes_model_weights` enforces this. Do not add
# a snapshot_download/hf_hub_download build step here.

COPY common /common
COPY lora-train/handler.py /handler.py

CMD ["python", "-u", "/handler.py"]
