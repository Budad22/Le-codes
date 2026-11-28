"""Extract disjoint pairs for pair-level training from annotated two-speaker dialogues."""
import argparse
from itertools import combinations
import json
from pathlib import Path
import random
import re

HERE = Path(__file__).resolve().parent
TOPICS = ["нет"] + json.loads((HERE.parents[3] / "engine/expectations/instructions.json").read_text())["topics"]


def build(selector, output):
    output.mkdir(exist_ok=True, parents=True)
    seen = set()
    # Assign duplicate examples to the validation split first, including reversed pairs.
    for split in ["validation", "train"]:
        examples = []
        rng = random.Random(357 if split == "train" else 124)

        def add(first, second, topic, source):
            a, b = first.strip(), second.strip()
            key = tuple(sorted(re.sub(r"[^а-яa-z0-9]", "", s.lower().replace("ё", "е")) for s in (a, b)))
            if all(key) and key not in seen:
                seen.add(key)
                examples.append({"a": a, "b": b, "label": TOPICS.index(topic), "source": source})

        for name in ["spoken-assessments", "factual-contrasts", "dialogue-events"]:
            for line in (HERE / (name + ".txt")).read_text(encoding="utf-8").splitlines():
                partition, topic, a, b, alternative, *question = line.split("|")
                if partition != split:
                    continue
                add(a, b, topic, name)
                if question:
                    add(question[0], b, "нет", name)
                    add(b, alternative, "нет", name)
                    add(a, alternative, topic, name)
                else:
                    add(a, alternative, "нет", name)
        if split == "train":
            for line in (HERE / "natural-contrasts.txt").read_text(encoding="utf-8").splitlines():
                topic, a, b, compatible = line.split("|")
                add(a, b, topic, "contrasts")
                add(a, compatible, "нет", "contrasts")

        for line in (selector / f"selector-{split}.jsonl").read_text(encoding="utf-8").splitlines():
            row = json.loads(line)
            turns = [s.split(". ", 1)[1].split(": ", 1) for s in row["messages"][1]["content"].splitlines()]
            positives = json.loads(row["answer"])["issues"]
            marked = {tuple(sorted((a-1, b-1))) for a, b, _ in positives}
            for a, b, topic in positives:
                add(turns[a-1][1], turns[b-1][1], topic, "selector")
            others = [(a,b) for a,b in combinations(range(len(turns)),2)
                      if turns[a][0] != turns[b][0] and (a,b) not in marked]
            rng.shuffle(others)
            if others:
                a, b = others[0]
                add(turns[a][1], turns[b][1], "нет", "selector")
        (output / (split + ".json")).write_text(json.dumps(examples, ensure_ascii=False), encoding="utf-8")


if __name__ == "__main__":
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("selector", type=Path)
    parser.add_argument("output", type=Path)
    args = parser.parse_args()
    build(args.selector, args.output)
