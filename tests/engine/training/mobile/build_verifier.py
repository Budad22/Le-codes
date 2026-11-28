"""Build pair-verification data from training dialogues and the Russian Commitment Bank."""
import itertools
import json
from pathlib import Path
import random
import sys
from zipfile import ZipFile

SYSTEM = json.loads((Path(__file__).resolve().parents[4] / "engine/expectations/instructions.json")
                    .read_text(encoding="utf-8"))["pairVerifier"]


def example(transcript, a, b, conflict):
    return {"messages": [{"role": "system", "content": SYSTEM}, {"role": "user",
            "content": transcript + f"\nПроверь реплики {a} и {b}."}], "answer": str(int(conflict))}


def from_dialogues(source, rng):
    positive, negative = [], []
    for row in source:
        text = row["messages"][-1]["content"]
        speakers = [line.partition(":")[0].partition(". ")[2] for line in text.splitlines()]
        gold = {(a, b) for a, b, _ in json.loads(row["answer"])["issues"]}
        if len(speakers) < 2 or len(text) > 900:
            continue
        pairs = [(a, b) for a, b in itertools.combinations(range(1, len(speakers) + 1), 2)
                 if speakers[a - 1] != speakers[b - 1]]
        negative_pairs = list(set(pairs) - gold)
        if negative_pairs:
            a, b = rng.choice(sorted(negative_pairs))
            negative.append(example(text, a, b, False))
        for a, b in gold:
            positive.append(example(text, a, b, True))
    rng.shuffle(positive)
    rng.shuffle(negative)
    limit = min(len(positive), len(negative))
    return positive[:limit] + negative[:limit]


def main(selector, archive, destination):
    rng = random.Random(4850)
    destination.mkdir(parents=True, exist_ok=True)
    with ZipFile(archive) as source:
        for split, file in [("train", "train"), ("validation", "val")]:
            rows = [json.loads(s) for s in (selector/f"selector-{split}.jsonl").read_text().splitlines()]
            data = from_dialogues(rows, rng)
            nli = [json.loads(s) for s in source.read(f"RCB/{file}.jsonl").decode().splitlines()]
            # Neutral is suitable here because the task asks for an explicit clash.
            for item in nli:
                if len(item["premise"]) + len(item["hypothesis"]) <= 560:
                    transcript = f"1. А: {item['premise']}\n2. Б: {item['hypothesis']}"
                    data.append(example(transcript, 1, 2, item["label"] == "contradiction"))
            rng.shuffle(data)
            if split == "validation":
                data = data[:80]
            (destination/f"selector-{split}.jsonl").write_text(
                "".join(json.dumps(row, ensure_ascii=False) + "\n" for row in data), encoding="utf-8")
            print(split, len(data), sum(row["answer"] == "1" for row in data))


if __name__ == "__main__":
    main(*map(Path, sys.argv[1:]))
