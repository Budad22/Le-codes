"""Build supervised pair and topic checks, including incorrect suggested topics."""
from collections import defaultdict
from itertools import combinations
import json
from pathlib import Path
import random
import sys


CONFIG = json.loads((Path(__file__).resolve().parents[4] / "engine/expectations/instructions.json").read_text())
TOPICS = CONFIG["topics"]
SYSTEM = CONFIG["topicVerifier"]


def build(sources, output):
    output.mkdir(exist_ok=True, parents=True)
    used = set()
    for split in ("train", "validation"):
        rng = random.Random(42137 if split == "train" else 9148)
        positives, negatives = [], []
        for base in sources:
            for line in (base / f"selector-{split}.jsonl").read_text().splitlines():
                row = json.loads(line)
                text = row["messages"][1]["content"]
                if len(text) > 900 or text in used:
                    continue
                used.add(text)
                speakers = [s.partition(". ")[2].partition(":")[0] for s in text.splitlines()]
                labels = defaultdict(set)
                for a, b, topic in json.loads(row["answer"])["issues"]:
                    labels[tuple(sorted((a, b)))].add(topic)

                def item(a, b, proposed, answer):
                    user = f"{text}\nПроверь реплики {a} и {b}. Предложенная тема: {proposed}."
                    return {"messages": [{"role": "system", "content": SYSTEM},
                                         {"role": "user", "content": user}], "answer": str(answer)}

                for (a, b), topics in labels.items():
                    for correct in TOPICS:
                        if correct not in topics:
                            continue
                        positives.append(item(a, b, correct, TOPICS.index(correct) + 1))
                        if len(topics) == 1:
                            wrong = rng.choice([t for t in TOPICS if t != correct])
                            positives.append(item(a, b, wrong, TOPICS.index(correct) + 1))
                pairs = [(a, b) for a, b in combinations(range(1, len(speakers) + 1), 2)
                         if speakers[a-1] != speakers[b-1] and (a, b) not in labels]
                if pairs:
                    a, b = rng.choice(pairs)
                    negatives.append(item(a, b, rng.choice(TOPICS), 0))
        rng.shuffle(positives)
        rng.shuffle(negatives)
        if split == "validation":
            positives, negatives = positives[:90], negatives[:60]
        rows = positives + negatives[:len(positives)]
        rng.shuffle(rows)
        (output / f"selector-{split}.jsonl").write_text(
            "".join(json.dumps(row, ensure_ascii=False) + "\n" for row in rows), encoding="utf-8")
        print(split, len(rows), flush=True)


if __name__ == "__main__":
    build([Path(p) for p in sys.argv[2:]], Path(sys.argv[1]))
