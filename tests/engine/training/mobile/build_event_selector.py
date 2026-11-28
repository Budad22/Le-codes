"""Prepare a selector that also links a disagreement to a later concession."""
import argparse
import json
from pathlib import Path
import random

from build_spoken_selector import example


SYSTEM = json.loads((Path(__file__).resolve().parents[4] / "engine/expectations/instructions.json").read_text())["events"]
OPENINGS = [[], ["Слышно меня?", "Да, слышно."], ["Секунду, я открою записи."],
            ["Мы можем уже начинать.", "Давай.", "У меня пара вопросов."]]
SIDETRACKS = [["Можно окно открыть?", "Да, конечно, открывай."],
              ["А ты сейчас с компьютера?", "С телефона."],
              ["Давай потом ещё созвонимся.", "Хорошо, договорились."]]


def event_row(lines, issues, rng, rough=False):
    left, right = rng.choice([("А", "Б"), ("Оля", "Игорь"), ("Участник 2", "Участник 1")])
    turns = []
    for person, text in lines:
        if rough and rng.random() < .55:
            text = rng.choice(["ну ", "— ", "я, я думаю, ", ""]) + text[:1].lower() + text[1:]
            text = text.rstrip(".!?").replace(",", "")
        turns.append(((left, right)[person], text))
    return example(SYSTEM, turns, issues)


def build(source, destination):
    entries = [line.split("|") for line in Path(__file__).with_name("dialogue-events.txt")
               .read_text().splitlines() if line.strip()]
    destination.mkdir(parents=True, exist_ok=True)
    for split, seed in [("train", 52783), ("validation", 19884)]:
        rng = random.Random(seed)
        cases = [fields[1:] for fields in entries if fields[0] == split]
        output = []
        for topic, a, b, acceptance, question in cases:
            for rough in [False, True]:
                for initial in OPENINGS:
                    prefix = [(i % 2, text) for i, text in enumerate(initial)]
                    first, second = len(prefix) + 1, len(prefix) + 2
                    aside = list(enumerate(rng.choice(SIDETRACKS)))
                    pair = prefix + [(0, a), (1, b)]
                    def add(lines, labels):
                        output.append(event_row(lines, labels, rng, rough))
                    add(pair, [[first, second, topic, 0]])
                    add(pair + [(0, acceptance)], [[first, second, topic, second + 1]])
                    add(pair + aside, [[first, second, topic, 0]])
                    add(pair + aside + [(0, acceptance)], [[first, second, topic, second + 3]])
                    add(prefix + [(0, question), (1, b), (0, acceptance)], [])
                    add(prefix + [(0, a), (0, "Поправлю себя. " + b), (1, "Угу, услышал.")], [])
                    other_topic, x, y, acc, _ = rng.choice([c for c in cases if c[0] != topic])
                    add(pair + [(1, x), (0, y), (1, acc)],
                        [[first, second, topic, 0], [second + 1, second + 2, other_topic, second + 3]])
        # Preserve the existing open-issue task as well as the original variety of language.
        old = [json.loads(line) for line in (source / f"selector-{split}.jsonl").read_text().splitlines()]
        rng.shuffle(old)
        output.extend(old[:len(output) // 3])
        for row in old:
            issues = json.loads(row["answer"])["issues"]
            # An earlier concession can be present in a negative legacy dialogue.
            if not issues or len(row["messages"][1]["content"].splitlines()) > 8:
                continue
            output.append({"messages": [{"role": "system", "content": SYSTEM}, row["messages"][1]],
                           "answer": json.dumps({"issues": [x + [0] for x in issues]}, ensure_ascii=False,
                                                separators=(",", ":"))})
        rng.shuffle(output)
        if split == "validation":
            output = output[:140]
        with (destination / f"selector-{split}.jsonl").open("w", encoding="utf-8") as out:
            for row in output:
                out.write(json.dumps(row, ensure_ascii=False) + "\n")
        print(split, len(output))


if __name__ == "__main__":
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("source", type=Path)
    parser.add_argument("destination", type=Path)
    args = parser.parse_args()
    build(args.source, args.destination)
