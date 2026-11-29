"""Prepare the two-speaker podcast evaluation from publisher HTML and 16 kHz mono WAVs.

Supply 151.html, 151.wav, 179.html, and 179.wav in the input directory.
The catalog identifies the publisher pages and original MP3 checksums.
"""
import argparse
import json
import wave
from html.parser import HTMLParser
from pathlib import Path


class PublisherTurns(HTMLParser):
    def __init__(self):
        super().__init__()
        self.rows = []
        self.speaker = None
        self.in_label = False
        self.parts = []

    def handle_starttag(self, tag, attrs):
        if tag == "p":
            self.speaker = None
            self.parts = []
        if tag == "b":
            classes = dict(attrs).get("class", "").split()
            if "speaker" in classes:
                self.speaker = next(c for c in classes if c.startswith("color"))
                self.in_label = True
        if tag == "br" and self.speaker:
            self.parts.append(" ")

    def handle_endtag(self, tag):
        if tag == "b":
            self.in_label = False
        if tag == "p" and self.speaker:
            self.rows.append((self.speaker, "".join(self.parts).strip()))
            self.speaker = None

    def handle_data(self, data):
        if self.speaker and not self.in_label:
            self.parts.append(data)


def prepare(source, dest):
    catalog = json.loads(Path(__file__).with_name("podcast-disagreements.json").read_text())
    dest.mkdir(parents=True, exist_ok=True)
    for episode in catalog["sources"]:
        html = PublisherTurns()
        html.feed((source / f"{episode}.html").read_text())
        with wave.open(str(source / f"{episode}.wav"), "rb") as audio:
            rate = audio.getframerate()
            if (rate, audio.getnchannels(), audio.getsampwidth()) != (16000, 1, 2):
                raise ValueError("Expected 16 kHz mono PCM16 audio")
            for case in catalog["cases"]:
                if case["episode"] != episode:
                    continue
                first, last = case["rows"]
                turns = html.rows[first - 1:last]
                if len(turns) != last - first + 1 or len({s for s, _ in turns}) != 2:
                    raise ValueError(f"Publisher rows changed in {episode} at {first}")
                key = f"{episode}-{first}"
                doc = [dict(id=i, speakerId=s, text=t) for i, (s, t) in enumerate(turns, 1)]
                (dest / f"{key}.json").write_text(json.dumps(doc, ensure_ascii=False))
                start, end = (round(t * rate) for t in case["audio_seconds"])
                audio.setpos(start)
                frames = audio.readframes(end - start)
                if len(frames) != 2 * (end - start):
                    raise ValueError(f"Incomplete recording for {key}")
                with wave.open(str(dest / f"{key}.wav"), "wb") as clip:
                    clip.setparams(audio.getparams())
                    clip.writeframes(frames)


if __name__ == "__main__":
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("source", type=Path)
    parser.add_argument("dest", type=Path)
    args = parser.parse_args()
    prepare(args.source, args.dest)
