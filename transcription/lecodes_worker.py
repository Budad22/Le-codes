"""Process LeCodes audio jobs on the team's own machine."""
from http.client import IncompleteRead
import io
import json
import logging
import os
from pathlib import Path
import sys
from threading import Thread
import time
from urllib.error import HTTPError
from urllib.parse import quote, urlsplit
from urllib.request import Request, urlopen
from uuid import uuid4

from start import configure_cuda_dlls


LIMIT = 10 * 1024 * 1024
ENDPOINT = "src/meeting/contest-asr.server.ts#"
log = logging.getLogger("lecodes-asr")


def temporary_network_error(error):
    if isinstance(error, HTTPError):
        return error.code in {408, 429, 500, 502, 503, 504}
    return isinstance(error, (OSError, IncompleteRead))


class LeCodesClient:
    def __init__(self, api, key, endpoint=ENDPOINT):
        self.endpoint = endpoint
        self.api = api.rstrip("/")
        self.key = key
        parsed = urlsplit(self.api)
        if parsed.scheme != "https" and not (parsed.scheme == "http" and parsed.hostname == "127.0.0.1"):
            raise ValueError("Set LECODES_ASR_API to the project's HTTPS RPC base")
        if not self.api.endswith("/api") or not 32 <= len(key) <= 128:
            raise ValueError("Set LECODES_ASR_API and ASR_WORKER_TOKEN")

    def call(self, method, *args):
        url = self.api + "/" + quote(self.endpoint + method, safe="")
        body = json.dumps({"args": [self.key, *args]}).encode()
        request = Request(url, body, {"Content-Type": "application/json"})
        with urlopen(request, timeout=25) as response:
            outcome = json.load(response)
        if not outcome.get("ok"):
            raise RuntimeError("LeCodes RPC rejected " + method + " (" + str(outcome.get("status")) + ")")
        return outcome["value"] if "value" in outcome else outcome.get("result")

    def recording(self, url):
        parsed = urlsplit(url)
        if parsed.username or parsed.password or (parsed.scheme != "https"
          and not (parsed.scheme == "http" and parsed.hostname == "127.0.0.1" and self.api.startswith("http://"))):
            raise ValueError("Invalid recording URL")
        for attempt in range(3):
            try:
                with urlopen(url, timeout=70) as response:
                    if urlsplit(response.url).scheme != parsed.scheme:
                        raise ValueError("Invalid recording redirect")
                    audio = response.read(LIMIT + 1)
                if not audio or len(audio) > LIMIT:
                    raise ValueError("Invalid recording size")
                return audio
            except (OSError, IncompleteRead) as error:
                if attempt == 2 or not temporary_network_error(error):
                    raise
                log.warning("LeCodes recording download retry %d (%s)", attempt + 1, type(error).__name__)
                time.sleep(2 ** attempt)


class LocalAsr:
    def __init__(self, origin, token):
        if urlsplit(origin).hostname != "127.0.0.1":
            raise ValueError("ASR_LOCAL_URL must point to the same machine")
        self.url = origin.rstrip("/") + "/v1/transcriptions"
        self.token = token

    def request(self, url, body=None, content_type=None):
        headers = {"Authorization": "Bearer " + self.token}
        if content_type:
            headers["Content-Type"] = content_type
        with urlopen(Request(url, body, headers), timeout=90 if body is not None else 30) as response:
            return json.load(response)

    def transcribe(self, source):
        boundary = uuid4().hex
        start = (
            f"--{boundary}\r\nContent-Disposition: form-data; name=\"audio\"; filename=\"recording\"\r\n"
            "Content-Type: application/octet-stream\r\n\r\n"
        ).encode()
        body = start + source.read() + f"\r\n--{boundary}--\r\n".encode()
        job = self.request(self.url, body, f"multipart/form-data; boundary={boundary}")
        deadline = time.monotonic() + 43 * 60
        reconnect_until = None
        while time.monotonic() < deadline:
            try:
                response = self.request(self.url + "/" + job["id"])
                reconnect_until = None
            except (OSError, IncompleteRead) as error:
                reconnect_until = reconnect_until or (time.monotonic() + 90)
                if not temporary_network_error(error) or time.monotonic() >= reconnect_until:
                    raise
                time.sleep(2)
                continue
            if response["state"] == "done":
                return response["turns"]
            if response["state"] == "failed":
                if response.get("error") == "audio_too_long":
                    raise OverflowError("Local transcription exceeded the duration limit")
                if response.get("error") == "invalid_audio":
                    raise ValueError("Local transcription could not decode the recording")
                raise RuntimeError("Local transcription failed")
            time.sleep(1)
        raise TimeoutError("Local transcription timed out")


def run(client, transcriber, invalid_audio, too_long):
    while True:
        lease = uuid4().hex
        try:
            job = client.call("claimRecording", lease)
            if not job:
                time.sleep(2)
                continue
        except (OSError, RuntimeError) as error:
            log.warning("Worker waiting for LeCodes (%s)", type(error).__name__)
            time.sleep(5)
            continue

        turns, failure = [], ""
        stage = "download"
        try:
            audio = client.recording(job["url"])
            stage = "recognition"
            turns = transcriber.transcribe(io.BytesIO(audio))
        except too_long:
            failure = "audio_too_long"
        except invalid_audio:
            failure = "invalid_audio"
        except ValueError:
            failure = "invalid_audio"
        except Exception as error:
            log.warning("Job %s failed during %s (%s)", job["id"], stage, type(error).__name__)
            failure = "download_failed" if stage == "download" else "processing_failed"
        for attempt in range(6):
            try:
                client.call("finishRecording", job["id"], lease, turns, failure)
                log.info("Job %s finished%s", job["id"], " with an error" if failure else "")
                break
            except (OSError, RuntimeError) as error:
                log.warning("Job %s: result delivery retry %d (%s)", job["id"], attempt + 1, type(error).__name__)
                time.sleep(min(15, 2 ** attempt))


def main():
    logging.basicConfig(level=logging.INFO, format="%(asctime)s %(levelname)s %(message)s")
    if len(sys.argv) == 2:
        settings = json.loads(Path(sys.argv[1]).read_text(encoding="utf-8"))
        for name in ("LECODES_ASR_API", "ASR_WORKER_TOKEN", "MEETING_ASR_DEVICE", "MEETING_ASR_MODEL", "HF_HUB_DISABLE_TELEMETRY", "ASR_LOCAL_URL", "MEETING_ASR_TOKEN"):
            if name in settings:
                os.environ[name] = settings[name]
    api, key = os.environ["LECODES_ASR_API"], os.environ["ASR_WORKER_TOKEN"]
    client = LeCodesClient(api, key)
    model_dir = os.environ.get("MEETING_RECAP_MODEL_DIR")
    if model_dir or os.environ.get("MEETING_RECAP_URL"):
        from recap_worker import run as run_recaps

        Thread(target=run_recaps, args=(api, key, Path(model_dir) if model_dir else None), daemon=True).start()
    local = os.environ.get("ASR_LOCAL_URL")
    if local:
        recognizer = LocalAsr(local, os.environ["MEETING_ASR_TOKEN"])
        log.info("LeCodes worker connected to the machine-local ASR service")
        run(client, recognizer, ValueError, OverflowError)
        return
    dlls = configure_cuda_dlls()
    try:
        from engine import AudioTooLong, InvalidAudio, Transcriber

        recognizer = Transcriber()
        log.info("LeCodes worker ready")
        run(client, recognizer, InvalidAudio, AudioTooLong)
    finally:
        for dll in dlls:
            dll.close()


if __name__ == "__main__":
    main()
