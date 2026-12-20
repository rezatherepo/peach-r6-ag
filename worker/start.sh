#!/usr/bin/env bash
# Boots a local ComfyUI server, waits for /system_stats, then starts the RunPod handler.
set -euo pipefail

COMFY_DIR="${COMFY_DIR:-/opt/ComfyUI}"
COMFY_PORT="${COMFY_PORT:-8188}"

cd "$COMFY_DIR"
python main.py --listen 127.0.0.1 --port "$COMFY_PORT" --disable-auto-launch > /tmp/comfyui.log 2>&1 &

echo "Waiting for ComfyUI on port ${COMFY_PORT}..."
for _ in $(seq 1 180); do
  if curl -sf "http://127.0.0.1:${COMFY_PORT}/system_stats" > /dev/null; then
    echo "ComfyUI is up."
    break
  fi
  sleep 1
done

if ! curl -sf "http://127.0.0.1:${COMFY_PORT}/system_stats" > /dev/null; then
  echo "ComfyUI failed to start; last log lines:" >&2
  tail -n 50 /tmp/comfyui.log >&2 || true
  exit 1
fi

cd /opt/worker
exec python -u handler.py