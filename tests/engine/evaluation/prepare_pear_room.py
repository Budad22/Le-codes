"""Download the shared room microphone for the annotated two-person Pears excerpts."""
import argparse
from array import array
import hashlib
import json
from pathlib import Path
import struct
import sys
import urllib.request
import wave


def byte_range(url, first, last):
    request = urllib.request.Request(f"{url}?bytes={first}-{last}",
                                     headers={"Range": f"bytes={first}-{last}"})
    with urllib.request.urlopen(request, timeout=45) as response:
        if response.status != 206 or not response.headers.get("Content-Range", "").startswith(
                f"bytes {first}-{last}/"):
            raise ValueError(f"Server did not return the requested WAV interval for {url}")
        data = response.read(last - first + 2)
    if len(data) != last - first + 1:
        raise ValueError("Incomplete WAV interval")
    return data


def download(case, destination):
    session = case["recording"]
    url = f"https://multidiscourse.iling-ran.ru/pears{session}/Pears{session}W-au.wav"
    head = byte_range(url, 0, 511)
    if head[:4] != b"RIFF" or head[8:12] != b"WAVE":
        raise ValueError("Expected a RIFF WAVE file")
    pos = 12
    fmt = None
    while pos + 8 <= len(head):
        name, size = struct.unpack_from("<4sI", head, pos)
        pos += 8
        if name == b"fmt ":
            fmt = struct.unpack_from("<HHIIHH", head, pos)
        if name == b"data":
            break
        pos += size + (size & 1)
    else:
        raise ValueError("Missing PCM data header")
    if fmt != (1, 2, 48000, 192000, 4, 16):
        raise ValueError(f"Unexpected room microphone format: {fmt}")
    start, end = (round(t * 48000) for t in case["interval"])
    if end <= start or end * 4 > size:
        raise ValueError("Interval outside PCM data")
    segment = byte_range(url, pos + start * 4, pos + end * 4 - 1)
    # These recordings are exactly 48 kHz stereo. Match the original test's
    # equal channel weights and 3:1 sample selection byte for byte.
    pcm = array("h")
    pcm.frombytes(segment)
    if sys.byteorder != "little":
        pcm.byteswap()
    mono = array("h", ((pcm[i] + pcm[i+1]) // 2 for i in range(0,len(pcm),6)))
    if sys.byteorder != "little":
        mono.byteswap()
    dest = destination / (case["id"] + ".wav")
    tmp = dest.with_suffix(".tmp")
    with wave.open(str(tmp), "wb") as out:
        out.setparams((1, 2, 16000, 0, "NONE", ""))
        out.writeframes(mono.tobytes())
    tmp.replace(dest)
    return hashlib.sha256(dest.read_bytes()).hexdigest()


if __name__ == "__main__":
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("destination", type=Path)
    args = parser.parse_args()
    args.destination.mkdir(parents=True, exist_ok=True)
    catalog = json.loads(Path(__file__).with_name("pear-dialogues.json").read_text())
    for item in catalog["cases"]:
        print(item["id"], download(item, args.destination), flush=True)
