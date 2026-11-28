"""Validate the API using the supplied Ogg without checking it into Git.

Start the transcription server, then pass the path to the reference recording.
"""
import argparse
import io
import json
import os
import re
import time
from urllib.error import HTTPError
from urllib.request import Request, urlopen
from uuid import uuid4
import wave

import av
import numpy as np

from engine import SAMPLE_RATE, read_audio

REFERENCE = [
    "а когда в итоге будет встреча",
    "ну я думаю завтра ну или сегодня ну или завтра",
]


def normalize(text):
    return " ".join(re.findall(r"[а-яё]+", text.lower()))


def audio_m4a(samples):
    buffer = io.BytesIO()
    with av.open(buffer, mode="w", format="mp4") as output:
        stream = output.add_stream("aac", rate=SAMPLE_RATE)
        stream.layout = "mono"
        frame = av.AudioFrame.from_ndarray(samples.reshape(1, -1), format="fltp", layout="mono")
        frame.sample_rate = SAMPLE_RATE
        for packet in stream.encode(frame):
            output.mux(packet)
        for packet in stream.encode():
            output.mux(packet)
    return buffer.getvalue()


def audio_wav(samples):
    buffer = io.BytesIO()
    pcm = (samples.clip(-1, 1) * 32767).astype("<i2")
    with wave.open(buffer, "wb") as output:
        output.setparams((1, 2, SAMPLE_RATE, 0, "NONE", "not compressed"))
        output.writeframes(pcm.tobytes())
    return buffer.getvalue()


def request(url, token=None, data=None, content_type=None):
    headers = {"Authorization": "Bearer " + token} if token else {}
    if content_type:
        headers["Content-Type"] = content_type
    try:
        response = urlopen(Request(url, data, headers), timeout=30)
    except HTTPError as error:
        response = error
    with response:
        return response.status, json.load(response)


def transcript(url, token, audio, name, expected_state="done"):
    boundary = uuid4().hex
    body = (f"--{boundary}\r\nContent-Disposition: form-data; name=\"audio\"; filename=\"{name}\"\r\n"
            "Content-Type: application/octet-stream\r\n\r\n").encode() + audio + f"\r\n--{boundary}--\r\n".encode()
    status, result = request(url, token, body, "multipart/form-data; boundary=" + boundary)
    assert status == 202, (status, result)
    job_url = url + "/" + result["id"]
    deadline = time.monotonic() + 180
    while time.monotonic() < deadline:
        status, result = request(job_url, token)
        assert status == 200, (status, result)
        if result["state"] != "running":
            assert result["state"] == expected_state, result
            return result
        time.sleep(0.5)
    raise TimeoutError(name)


def assert_dialogue(turns, added_pause=0):
    assert [normalize(turn["text"]) for turn in turns] == REFERENCE, turns
    assert all(turn.get("speakerId") for turn in turns), turns
    assert turns[0]["speakerId"] != turns[1]["speakerId"], turns
    assert turns[1]["startMs"] - turns[0]["endMs"] >= added_pause - 500, turns


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("ogg", type=argparse.FileType("rb"))
    parser.add_argument("--origin", default="http://127.0.0.1:8765")
    args = parser.parse_args()
    token = os.environ["MEETING_ASR_TOKEN"]
    url = args.origin + "/v1/transcriptions"
    assert request(args.origin + "/v1/health")[0] == 401
    assert request(args.origin + "/v1/health", token) == (200, {"ready": True})
    ogg = args.ogg.read()
    assert_dialogue(transcript(url, token, ogg, "reference.ogg")["turns"])
    print("PASS Ogg: exact words and two voices", flush=True)

    samples = read_audio(io.BytesIO(ogg))
    cut = round(2.6 * SAMPLE_RATE)
    silence = np.zeros(24 * SAMPLE_RATE, dtype=np.float32)
    # Preserve speech verbatim with leading, trailing and inter-speaker silence.
    paused = np.concatenate((silence, samples[:cut], silence, samples[cut:], silence))
    assert_dialogue(transcript(url, token, audio_m4a(paused), "pauses.m4a")["turns"], 24_000)
    print("PASS AAC/M4A: three 24-second silences and exact words", flush=True)

    assert_dialogue(transcript(url, token, audio_wav(paused), "pauses.wav")["turns"], 24_000)
    print("PASS PCM/WAV: three 24-second silences, exact words, and exactly two turns", flush=True)

    mid_turn = round(4.4 * SAMPLE_RATE)
    seconds = np.arange(len(silence)) / SAMPLE_RATE
    rng = np.random.default_rng(492)
    room_tone = (rng.standard_normal(len(silence)) * 0.002 + 0.004 * np.sin(2 * np.pi * 140 * seconds)).astype(np.float32)
    for label, pause in (("silence", silence), ("room tone", room_tone)):
        interrupted = np.concatenate((samples[:mid_turn], pause, samples[mid_turn:]))
        turns = transcript(url, token, audio_m4a(interrupted), "same-speaker-pause.m4a")["turns"]
        assert len(turns) == 3, turns
        assert normalize(turns[0]["text"]) == REFERENCE[0], turns
        assert normalize(turns[1]["text"] + " " + turns[2]["text"]) == REFERENCE[1], turns
        assert all(turn.get("speakerId") for turn in turns), turns
        assert turns[0]["speakerId"] != turns[1]["speakerId"] == turns[2]["speakerId"], turns
        assert turns[2]["startMs"] - turns[1]["endMs"] >= 23_500, turns
        print(f"PASS AAC/M4A: same speaker after 24 seconds of {label}", flush=True)

    assert transcript(url, token, audio_m4a(silence), "silence.m4a")["turns"] == []
    assert transcript(url, token, b"not audio", "bad.ogg", "failed")["error"] == "invalid_audio"
    print("PASS silence, invalid file and authentication", flush=True)


if __name__ == "__main__":
    main()
