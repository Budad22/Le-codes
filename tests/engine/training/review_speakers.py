"""Compare mono-input speaker turns with a stereo reference that isolates the speakers."""
import argparse
import json
import wave
from pathlib import Path

import numpy as np


def evaluate(reference, turns, seconds, margin=12):
    with wave.open(str(reference), "rb") as source:
        if source.getnchannels() != 2 or source.getsampwidth() != 2:
            raise ValueError("Need a stereo PCM16 reference with one participant per channel")
        samples_per_frame = round(source.getframerate() * 0.02)
        raw = source.readframes(round(seconds * source.getframerate()))
    values = np.frombuffer(raw, dtype="<i2").reshape(-1, 2).astype(float)
    frames = values[:len(values) // samples_per_frame * samples_per_frame].reshape(-1, samples_per_frame, 2)
    db = 10 * np.log10(np.square(frames).mean(axis=1) + 1) - 20 * np.log10(32768)
    speakers = list(dict.fromkeys(t["speakerId"] for t in turns))
    if len(speakers) > 2:
        raise ValueError("Expected at most two transcript speakers")
    counts = np.zeros((2, 2), dtype=int)
    uncovered = 0
    for i, levels in enumerate(db):
        if levels.max() < -42 or abs(levels[0] - levels[1]) < margin:
            continue
        ms = i * 20 + 10
        active = {t["speakerId"] for t in turns if t["startMs"] <= ms < t["endMs"]}
        if len(active) != 1:
            uncovered += 1
            continue
        counts[levels.argmax(), speakers.index(active.pop())] += 1
    covered = int(counts.sum())
    correct = int(max(counts.trace(), counts[::-1].trace()))
    total = covered + uncovered
    return dict(eligible_seconds=round(total * .02, 2), covered_seconds=round(covered * .02, 2),
                correct_seconds=round(correct * .02, 2), coverage=covered / total if total else None,
                correct_of_covered=correct / covered if covered else None,
                correct_of_eligible=correct / total if total else None)


if __name__ == "__main__":
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("reference", type=Path)
    parser.add_argument("turns", type=Path)
    parser.add_argument("--seconds", type=float, required=True)
    args = parser.parse_args()
    print(json.dumps(evaluate(args.reference, json.loads(args.turns.read_text()), args.seconds)))
