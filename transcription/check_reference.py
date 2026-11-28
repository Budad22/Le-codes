"""Verify two-speaker and monologue transcription against synthetic audio cases."""
import argparse
import json
import os
from pathlib import Path
import re
import time
from urllib.error import HTTPError
from urllib.request import Request, urlopen
from uuid import uuid4


def words(text):
    return re.findall(r"[а-яa-z]+|\d+", text.casefold().replace("ё", "е"))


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


def assert_transcript(turns, expected, pause=None):
    expected_words = [(word, turn["speaker"]) for turn in expected for word in words(turn["text"])]
    actual_words = [(word, turn) for turn in turns for word in words(turn["text"])]
    assert [word for word, _ in actual_words] == [word for word, _ in expected_words], turns
    assert all(words(turn["text"]) for turn in turns), turns
    labels = {}
    for (_, actual), (_, speaker) in zip(actual_words, expected_words):
        label = actual.get("speakerId")
        assert label and labels.setdefault(label, speaker) == speaker, turns
    assert len(labels) == len(set(labels.values())) == len({speaker for _, speaker in expected_words}), turns
    if pause:
        count = sum(len(words(turn["text"])) for turn in expected[:pause["afterTurn"]])
        previous, current = actual_words[count - 1][1], actual_words[count][1]
        assert current["startMs"] - previous["endMs"] >= pause["minimumMs"], turns


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("fixtures", type=Path, help="JSON file with audio paths and expected turns")
    parser.add_argument("--origin", default="http://127.0.0.1:8765")
    args = parser.parse_args()
    token = os.environ["MEETING_ASR_TOKEN"]
    url = args.origin + "/v1/transcriptions"
    assert request(args.origin + "/v1/health")[0] == 401
    assert request(args.origin + "/v1/health", token) == (200, {"ready": True})

    for case in json.loads(args.fixtures.read_text(encoding="utf-8")):
        path = args.fixtures.parent / case["file"]
        result = transcript(url, token, path.read_bytes(), path.name)
        assert_transcript(result["turns"], case["turns"], case.get("pause"))
        print(f"PASS {path.name}: exact words, speakers and required pause", flush=True)

    assert transcript(url, token, b"not audio", "bad.ogg", "failed")["error"] == "invalid_audio"
    print("PASS invalid file and authentication", flush=True)


if __name__ == "__main__":
    main()
