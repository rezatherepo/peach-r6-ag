# Peach Studio — RunPod Serverless image for the ComfyUI worker.
# Build from the repo root:  docker build -f worker/Dockerfile -t peach-worker .
# The base tag follows RunPod's published base images; pin a digest before production use.
FROM runpod/base:0.6.2-cuda12.4.1

ENV COMFY_DIR=/opt/ComfyUI \
    COMFY_URL=http://127.0.0.1:8188 \
    PYTHONUNBUFFERED=1 \
    PIP_NO_CACHE_DIR=1

# ComfyUI — set COMFYUI_REF to a release tag or commit hash for reproducible builds
ARG COMFYUI_REF=master
RUN git clone https://github.com/comfyanonymous/ComfyUI.git "$COMFY_DIR" \
    && cd "$COMFY_DIR" \
    && git checkout "$COMFYUI_REF" \
    && pip install -r requirements.txt

# Core custom nodes used by worker/workflows/*.json
RUN cd "$COMFY_DIR/custom_nodes" \
    && git clone --depth 1 https://github.com/Kosinkadink/ComfyUI-VideoHelperSuite.git \
    && git clone --depth 1 https://github.com/Fannovel16/ComfyUI-Frame-Interpolation.git \
    && git clone --depth 1 https://github.com/cubiq/ComfyUI_InstantID.git \
    && git clone --depth 1 https://github.com/Gourieff/ComfyUI-ReActor.git \
    && pip install -r ComfyUI-VideoHelperSuite/requirements.txt \
    && pip install -r ComfyUI-Frame-Interpolation/requirements.txt \
    && pip install -r ComfyUI_InstantID/requirements.txt \
    && pip install -r ComfyUI-ReActor/requirements.txt || true

COPY worker/extra_model_paths.yaml "$COMFY_DIR/extra_model_paths.yaml"
COPY worker/requirements.txt /opt/worker/requirements.txt
RUN pip install -r /opt/worker/requirements.txt

COPY worker/handler.py worker/manifest.json worker/start.sh /opt/worker/
COPY worker/workflows /opt/worker/workflows
RUN chmod +x /opt/worker/start.sh

WORKDIR /opt/worker
ENTRYPOINT ["bash", "/opt/worker/start.sh"]