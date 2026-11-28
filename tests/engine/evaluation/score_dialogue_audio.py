"""Evaluate two-speaker audio against alternating reference turns in corpus subdirectories."""

import argparse
import json
import re
from collections import Counter
from pathlib import Path


def words(text):
    # The teaching transcripts give a numeral and its pronunciation together.
    text = re.sub(r"(\d+)\s*\([а-яё]+(?:\s+[а-яё]+)*\)", r"\1 ", text.lower())
    return re.findall(r"[а-яa-z0-9]+", text.replace("ё", "е"))


def align(reference, recognized):
    """Count word edits and tabulate speakers for words matched by one optimal alignment."""
    grid = [list(range(len(recognized) + 1))]
    for i, (word, _) in enumerate(reference, 1):
        row = [i]
        previous = grid[-1]
        for j, (other, _) in enumerate(recognized, 1):
            row.append(min(row[-1] + 1, previous[j] + 1, previous[j - 1] + (word != other)))
        grid.append(row)
    i, j = len(reference), len(recognized)
    matches = Counter()
    while i or j:
        if i and j:
            word, speaker = reference[i - 1]
            other, predicted = recognized[j - 1]
            if grid[i][j] == grid[i - 1][j - 1] + (word != other):
                if word == other:
                    matches[speaker, predicted] += 1
                i, j = i - 1, j - 1
                continue
        if i and grid[i][j] == grid[i - 1][j] + 1:
            i -= 1
        else:
            j -= 1
    return grid[-1][-1], matches


def score_turns(sources, turns):
    reference = []
    for i, turn in enumerate(sources):
        if isinstance(turn, str):
            speaker, text = i % 2, turn
        else:
            speaker, text = turn["speakerId"], turn["text"]
        reference.extend((w, speaker) for w in words(text))
    recognized = [(w, turn["speakerId"]) for turn in turns for w in words(turn["text"])]
    errors, matches = align(reference, recognized)

    def speaker_streams(stream):
        by_speaker = {}
        for word, speaker in stream:
            by_speaker.setdefault(speaker, []).append((word, speaker))
        if len(by_speaker) > 2:
            raise ValueError("expected at most two speakers per recording")
        return list(by_speaker.items()) + [(None, [])] * (2 - len(by_speaker))

    # For cpWER compare the complete stream of each person. The temporal order
    # between simultaneous voices has no bearing on the order within a stream.
    actual, predicted = speaker_streams(reference), speaker_streams(recognized)
    permutations = (predicted, predicted[::-1])
    attributed = max(sum(matches[a, b] for (a, _), (b, _) in zip(actual, order)) for order in permutations)
    cp_errors = min(sum(align(a, b)[0] for (_, a), (_, b) in zip(actual, order)) for order in permutations)
    return Counter(word_errors=errors, reference_words=len(reference), matched_words=sum(matches.values()),
                   matched_and_attributed=attributed, cp_word_errors=cp_errors)


def score(folder):
    sources = json.loads((folder / "source.json").read_text())["turns"]
    turns = json.loads((folder / "audio-turns.json").read_text())
    return score_turns(sources, turns)


if __name__ == "__main__":
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("corpus", type=Path)
    args = parser.parse_args()
    directories = sorted(p.parent for p in args.corpus.glob("*/source.json"))
    if not directories:
        parser.error("no reference transcripts found")
    total = Counter()
    for directory in directories:
        result = score(directory)
        print(directory.name, json.dumps(result))
        total.update(result)
    print("total", len(directories), json.dumps(total))
