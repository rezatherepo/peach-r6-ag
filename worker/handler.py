"""Peach Studio RunPod Serverless worker (ComfyUI).

Contract (see lib/providers/types.ts + worker/README.md):

  input  = { workflowKey, capability, inputs: { photos: [{url, role}], sourceClipUrl?, refVideoUrl? },
             prompt?, negativePrompt?, config?, output: { putUrl, key, contentType } }
  output = { ok: true, outputKey, contentType, width?, height?, frames?, fps?, durationMs, comfyPromptId, workflowKey }
         | { ok: false, error: { code, message, retryable }, durationMs }

The handler downloads the signed input URLs, uploads them into ComfyUI's input
folder, fills the API-format workflow template from worker/workflows/, queues it
on the local ComfyUI server, waits for /history, fetches the produced file and
PUTs it to the presigned R2 URL.
"""

from __future__ import annotations

import json
import os
import re
import shutil
import tempfile
import time
import uuid
from pathlib import Path
from typing import Any

import requests

WORKER_DIR = Path(__file__).resolve().parent
MANIFEST_PATH = WORKER_DIR / "manifest.json"
PLACEHOLDER = re.compile(r"\{\{([a-z0-9_]+)\}\}")
PLACEHOLDER_FULL = re.compile(r"^\{\{([a-z0-9_]+)\}\}$")
REQUEST_TIMEOUT = int(os.environ.get("PEACH_HTTP_TIMEOUT_SECONDS", "300"))
COMFY_TIMEOUT = int(os.environ.get("COMFY_TIMEOUT_SECONDS", "1200"))
COMFY_POLL_INTERVAL = float(os.environ.get("COMFY_POLL_INTERVAL_SECONDS", "2"))
COMFY_INPUT_SUBFOLDER = os.environ.get("COMFY_INPUT_SUBFOLDER", "peach")
PHOTO_PLACEHOLDER_ALIASES = (
    ("input_image", "photo_0"),
    ("ref_image", "photo_0"),
    ("source_image", "photo_0"),
    ("ref_image_2", "photo_1"),
    ("ref_image_3", "photo_2"),
    ("photo_0", "photo_0"),
    ("photo_1", "photo_1"),
    ("photo_2", "photo_2"),
)
PHOTO_REQUIRED_KEYS = {placeholder for placeholder, _ in PHOTO_PLACEHOLDER_ALIASES}


class WorkerError(Exception):
    def __init__(self, code: str, message: str, retryable: bool = False) -> None:
        super().__init__(message)
        self.code = code
        self.message = message
        self.retryable = retryable


def load_manifest() -> dict[str, Any]:
    with MANIFEST_PATH.open("r", encoding="utf-8") as fh:
        return json.load(fh)


def comfy_url() -> str:
    return os.environ.get("COMFY_URL", "http://127.0.0.1:8188").rstrip("/")


def load_workflow(entry: dict[str, Any]) -> dict[str, Any]:
    path = WORKER_DIR / "workflows" / entry["file"]
    if not path.is_file():
        raise WorkerError("WORKFLOW_FILE_MISSING", f"Workflow file not found: {entry['file']}")
    with path.open("r", encoding="utf-8") as fh:
        return json.load(fh)


def download(url: str, dest: Path) -> Path:
    dest.parent.mkdir(parents=True, exist_ok=True)
    try:
        with requests.get(url, stream=True, timeout=REQUEST_TIMEOUT) as response:
            response.raise_for_status()
            with dest.open("wb") as fh:
                shutil.copyfileobj(response.raw, fh)
    except requests.RequestException as exc:
        raise WorkerError("INPUT_DOWNLOAD_FAILED", f"Could not download {url}: {exc}", retryable=True) from exc
    return dest


def upload_to_comfy(source: Path, media_type: str) -> str:
    """Upload a file into ComfyUI's input folder and return the name to use in LoadImage/VHS_LoadVideo."""
    def post(endpoint: str, field: str) -> requests.Response:
        with source.open("rb") as fh:
            return requests.post(
                f"{comfy_url()}{endpoint}",
                files={field: (source.name, fh)},
                data={"overwrite": "true", "subfolder": COMFY_INPUT_SUBFOLDER},
                timeout=REQUEST_TIMEOUT,
            )

    if media_type == "image":
        response = post("/upload/image", "image")
    else:
        # ComfyUI builds differ on the /upload/video field name; fall back to the image endpoint.
        response = post("/upload/video", "video")
        if response.status_code in (400, 404, 422):
            response = post("/upload/image", "image")
    if not response.ok:
        raise WorkerError("COMFY_UPLOAD_FAILED", f"ComfyUI upload failed ({response.status_code}): {response.text[:300]}", retryable=True)
    payload = response.json()
    name = payload.get("name") or source.name
    subfolder = payload.get("subfolder") or COMFY_INPUT_SUBFOLDER
    return f"{subfolder}/{name}" if subfolder else name


def coerce_number(value: Any) -> int | float:
    if isinstance(value, bool):
        return int(value)
    if isinstance(value, (int, float)):
        return value
    text = str(value).strip()
    try:
        return int(text)
    except ValueError:
        try:
            return float(text)
        except ValueError as exc:
            raise WorkerError("BAD_NUMERIC", f"{value!r} is not a number") from exc


def build_params(entry: dict[str, Any], job_input: dict[str, Any], media: dict[str, str]) -> dict[str, Any]:
    params: dict[str, Any] = dict(entry.get("defaults", {}))
    numeric = set(entry.get("numeric", []))

    config = job_input.get("config") or {}
    for key, value in config.items():
        if key in params and value is not None:
            params[key] = coerce_number(value) if key in numeric else str(value)

    if "prompt" in params and job_input.get("prompt"):
        params["prompt"] = str(job_input["prompt"]).strip()
    if "negative_prompt" in params and job_input.get("negativePrompt") is not None:
        params["negative_prompt"] = str(job_input.get("negativePrompt") or "").strip()

    uploads = job_input.get("_uploads") or {}
    for placeholder, default_key in (
        *PHOTO_PLACEHOLDER_ALIASES,
        ("ref_video", "ref_video"),
        ("input_video", "input_video"),
    ):
        if placeholder in params and default_key in uploads:
            params[placeholder] = uploads[default_key]

    if "output_prefix" in params:
        params["output_prefix"] = f"{params['output_prefix']}-{uuid.uuid4().hex[:8]}"
    return params


def apply_params(workflow: dict[str, Any], params: dict[str, Any], numeric: set[str]) -> dict[str, Any]:
    filled: dict[str, Any] = {}
    for node_id, node in workflow.items():
        inputs: dict[str, Any] = {}
        for name, value in (node.get("inputs") or {}).items():
            if isinstance(value, str) and "{{" in value:
                full = PLACEHOLDER_FULL.match(value)
                if full:
                    key = full.group(1)
                    if key not in params:
                        raise WorkerError("MISSING_PLACEHOLDER", f"No value for {{{{{key}}}}} (node {node_id}.{name})")
                    inputs[name] = coerce_number(params[key]) if key in numeric else params[key]
                else:
                    inputs[name] = PLACEHOLDER.sub(lambda m: str(params[m.group(1)]) if m.group(1) in params else _missing(m), value)
            else:
                inputs[name] = value
        filled[node_id] = {**node, "inputs": inputs}
    return filled


def _missing(match: re.Match[str]) -> str:
    raise WorkerError("MISSING_PLACEHOLDER", f"No value for {{{{{match.group(1)}}}}}")


def queue_prompt(workflow: dict[str, Any]) -> str:
    client_id = uuid.uuid4().hex
    response = requests.post(f"{comfy_url()}/prompt", json={"prompt": workflow, "client_id": client_id}, timeout=120)
    if not response.ok:
        raise WorkerError("COMFY_REJECTED", f"ComfyUI rejected the workflow ({response.status_code}): {response.text[:800]}")
    prompt_id = response.json().get("prompt_id")
    if not prompt_id:
        raise WorkerError("COMFY_REJECTED", "ComfyUI did not return a prompt_id")
    return str(prompt_id)


def wait_for_history(prompt_id: str) -> dict[str, Any]:
    deadline = time.time() + COMFY_TIMEOUT
    while time.time() < deadline:
        try:
            response = requests.get(f"{comfy_url()}/history/{prompt_id}", timeout=30)
        except requests.RequestException:
            response = None
        if response is not None and response.ok:
            history = response.json()
            if prompt_id in history:
                record = history[prompt_id]
                status = record.get("status") or {}
                if status.get("status_str") == "error":
                    raise WorkerError("COMFY_EXECUTION_ERROR", json.dumps(status.get("messages", []))[:800], retryable=True)
                return record
        time.sleep(COMFY_POLL_INTERVAL)
    raise WorkerError("TIMEOUT", f"ComfyUI did not finish within {COMFY_TIMEOUT}s", retryable=True)


def first_output(history: dict[str, Any]) -> tuple[str, str, str]:
    for node_output in (history.get("outputs") or {}).values():
        for key in ("images", "gifs", "videos"):
            items = node_output.get(key) or []
            if items:
                item = items[0]
                return item["filename"], item.get("subfolder", "") or "", item.get("type", "output") or "output"
    raise WorkerError("NO_OUTPUT", "ComfyUI finished without an output file", retryable=True)


def fetch_output(filename: str, subfolder: str, folder_type: str) -> tuple[bytes, str]:
    response = requests.get(
        f"{comfy_url()}/view",
        params={"filename": filename, "subfolder": subfolder, "type": folder_type},
        timeout=REQUEST_TIMEOUT,
    )
    if not response.ok:
        raise WorkerError("COMFY_FETCH_FAILED", f"ComfyUI /view failed ({response.status_code})", retryable=True)
    content_type = response.headers.get("Content-Type") or "application/octet-stream"
    return response.content, content_type


def put_to_storage(output: dict[str, Any], content: bytes, fallback_content_type: str = "application/octet-stream") -> str:
    content_type = str(output.get("contentType") or fallback_content_type or "application/octet-stream")
    response = requests.put(output["putUrl"], data=content, headers={"Content-Type": content_type}, timeout=REQUEST_TIMEOUT)
    if response.status_code not in (200, 201, 204):
        raise WorkerError("OUTPUT_UPLOAD_FAILED", f"PUT to storage failed ({response.status_code}): {response.text[:200]}", retryable=True)
    return content_type


def upload_inputs(job_input: dict[str, Any], workdir: Path, entry: dict[str, Any] | None = None) -> dict[str, str]:
    """Download every signed input URL and push it into ComfyUI. Returns placeholder -> ComfyUI file name."""
    inputs = job_input.get("inputs") or {}
    photos = inputs.get("photos") or []
    required = set((entry or {}).get("required") or [])
    requires_photo = True if entry is None else any(req in PHOTO_REQUIRED_KEYS or req.startswith("photo_") for req in required)
    if not photos and requires_photo:
        raise WorkerError("BAD_INPUT", "inputs.photos must contain at least one signed URL")
    uploads: dict[str, str] = {}
    for index, photo in enumerate(photos[:3]):
        url = photo.get("url") if isinstance(photo, dict) else str(photo)
        if not url:
            raise WorkerError("BAD_INPUT", f"inputs.photos[{index}].url is missing")
        suffix = Path(url.split("?", 1)[0]).suffix or ".png"
        path = download(url, workdir / f"photo_{index}{suffix}")
        uploads[f"photo_{index}"] = upload_to_comfy(path, "image")

    ref_video_url = inputs.get("refVideoUrl")
    if ref_video_url:
        path = download(ref_video_url, workdir / "ref_video.mp4")
        uploads["ref_video"] = upload_to_comfy(path, "video")

    source_clip_url = inputs.get("sourceClipUrl")
    if source_clip_url:
        path = download(source_clip_url, workdir / "input_video.mp4")
        uploads["input_video"] = upload_to_comfy(path, "video")
    elif "ref_video" in uploads and "input_video" not in uploads:
        uploads["input_video"] = uploads["ref_video"]

    if "input_video" in required and "input_video" not in uploads:
        raise WorkerError("BAD_INPUT", "inputs.sourceClipUrl is required")
    if "ref_video" in required and "ref_video" not in uploads:
        raise WorkerError("BAD_INPUT", "inputs.refVideoUrl is required")
    return uploads


def handler(job: dict[str, Any]) -> dict[str, Any]:
    started = time.time()
    job_input = job.get("input") or {}
    workflow_key = str(job_input.get("workflowKey") or "")
    output = job_input.get("output") or {}
    try:
        manifest = load_manifest()
        entry = manifest["workflows"].get(workflow_key)
        if not entry:
            raise WorkerError("UNKNOWN_WORKFLOW", f"Unknown workflowKey: {workflow_key!r}")
        if not output.get("putUrl") or not output.get("key"):
            raise WorkerError("BAD_INPUT", "output.putUrl and output.key are required")

        with tempfile.TemporaryDirectory(prefix="peach-job-") as tmp:
            uploads = upload_inputs(job_input, Path(tmp), entry)
            job_with_uploads = {**job_input, "_uploads": uploads}
            params = build_params(entry, job_with_uploads, uploads)
            workflow = load_workflow(entry)
            filled = apply_params(workflow, params, set(entry.get("numeric", [])))
            prompt_id = queue_prompt(filled)
            history = wait_for_history(prompt_id)
            filename, subfolder, folder_type = first_output(history)
            content, view_content_type = fetch_output(filename, subfolder, folder_type)
            content_type = put_to_storage(output, content, view_content_type)

        result: dict[str, Any] = {
            "ok": True,
            "outputKey": output["key"],
            "contentType": content_type,
            "durationMs": int((time.time() - started) * 1000),
            "comfyPromptId": prompt_id,
            "workflowKey": workflow_key,
        }
        for key in ("width", "height", "frames"):
            if key in params:
                result[key] = int(coerce_number(params[key]))
        if "fps" in params:
            result["fps"] = coerce_number(params["fps"])
        return result
    except WorkerError as exc:
        return {"ok": False, "error": {"code": exc.code, "message": exc.message, "retryable": exc.retryable}, "durationMs": int((time.time() - started) * 1000)}
    except Exception as exc:  # noqa: BLE001 - surface any unexpected failure to the orchestrator
        return {"ok": False, "error": {"code": "INTERNAL", "message": f"{type(exc).__name__}: {exc}", "retryable": True}, "durationMs": int((time.time() - started) * 1000)}


if __name__ == "__main__":
    import runpod

    runpod.serverless.start({"handler": handler})