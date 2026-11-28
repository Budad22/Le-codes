"""Private HTTPS-proxied transcription API. Run with one worker."""
import asyncio
from dataclasses import dataclass
import hmac
import io
import logging
import os
import re
import secrets
from contextlib import asynccontextmanager

from fastapi import FastAPI, HTTPException, Request
from starlette.datastructures import UploadFile
from starlette.formparsers import MultiPartException
from starlette.responses import JSONResponse

from engine import AudioTooLong, InvalidAudio, Transcriber

FILE_LIMIT = 160 * 1024 * 1024
BODY_LIMIT = FILE_LIMIT + 64 * 1024
RESULT_TTL = 600
log = logging.getLogger(__name__)


@dataclass
class Job:
    state: str = "running"
    turns: list[dict] | None = None
    error: str | None = None


@asynccontextmanager
async def lifespan(app: FastAPI):
    token = os.environ.get("MEETING_ASR_TOKEN", "")
    if not re.fullmatch(r"[A-Za-z0-9_-]{32,128}", token):
        raise RuntimeError("Set MEETING_ASR_TOKEN to a random URL-safe token")
    app.state.auth = ("Bearer " + token).encode()
    app.state.engine = await asyncio.to_thread(Transcriber)
    app.state.jobs = {}
    app.state.upload = asyncio.Lock()
    app.state.tasks = set()
    yield
    await asyncio.gather(*app.state.tasks, return_exceptions=True)


app = FastAPI(lifespan=lifespan, docs_url=None, redoc_url=None, openapi_url=None)


@app.middleware("http")
async def private_api(request: Request, call_next):
    actual = request.headers.get("authorization", "").encode()
    if not hmac.compare_digest(actual, request.app.state.auth):
        return JSONResponse({"detail": "unauthorized"}, status_code=401,
                            headers={"Cache-Control": "no-store"})
    response = await call_next(request)
    response.headers["Cache-Control"] = "no-store"
    return response


@app.get("/v1/health")
async def health():
    return {"ready": True}


async def read_upload(request: Request) -> bytes:
    # Count all bytes, including chunked uploads and multipart headers.
    received = 0

    async def limited_receive():
        nonlocal received
        message = await request.receive()
        received += len(message.get("body", b""))
        if received > BODY_LIMIT:
            raise MultiPartException("audio_too_large")
        return message

    limited = Request(request.scope, limited_receive)
    try:
        async with limited.form(max_files=1, max_fields=0) as form:
            audio = form.get("audio")
            if not isinstance(audio, UploadFile):
                raise HTTPException(400, "missing_audio")
            data = await audio.read(FILE_LIMIT + 1)
    except HTTPException as cause:
        if received > BODY_LIMIT:
            raise HTTPException(413, "audio_too_large") from cause
        raise
    if len(data) > FILE_LIMIT:
        raise HTTPException(413, "audio_too_large")
    if not data:
        raise HTTPException(400, "missing_audio")
    return data


async def run_job(state, job_id: str, data: bytes):
    job = state.jobs[job_id]
    try:
        job.turns = await asyncio.to_thread(state.engine.transcribe, io.BytesIO(data))
        job.state = "done"
    except AudioTooLong:
        job.error, job.state = "audio_too_long", "failed"
    except InvalidAudio:
        job.error, job.state = "invalid_audio", "failed"
    except Exception as cause:
        log.warning("Transcription failed (%s)", type(cause).__name__)
        job.error, job.state = "processing_failed", "failed"
    finally:
        asyncio.get_running_loop().call_later(RESULT_TTL, state.jobs.pop, job_id, None)


@app.post("/v1/transcriptions", status_code=202)
async def submit(request: Request):
    state = request.app.state
    if state.upload.locked() or len(state.jobs) >= 64 or any(job.state == "running" for job in state.jobs.values()):
        raise HTTPException(429, "busy")
    async with state.upload:
        data = await read_upload(request)
        job_id = secrets.token_hex(16)
        state.jobs[job_id] = Job()
        task = asyncio.create_task(run_job(state, job_id, data))
        state.tasks.add(task)
        task.add_done_callback(state.tasks.discard)
    return {"id": job_id}


@app.get("/v1/transcriptions/{job_id}")
async def read_job(request: Request, job_id: str):
    job = request.app.state.jobs.get(job_id)
    if job is None:
        raise HTTPException(404, "job_not_found")
    if job.state == "done":
        return {"state": "done", "turns": job.turns}
    if job.state == "failed":
        return {"state": "failed", "error": job.error}
    return {"state": "running"}
