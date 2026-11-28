"""Prepare dialogue-selector adaptation on uneven, conversational ASR-style turns."""
import argparse
import json
from pathlib import Path
import random


def example(system, turns, issues):
    transcript = "\n".join(f"{i}. {speaker}: {text}" for i, (speaker, text) in enumerate(turns, 1))
    answer = json.dumps({"issues": issues}, ensure_ascii=False, separators=(",", ":"))
    return {"messages": [{"role": "system", "content": system}, {"role": "user", "content": transcript}], "answer": answer}


def vary(row, rng):
    turns = []
    mapping = {}
    speakers = {}
    for i, line in enumerate(row["messages"][1]["content"].splitlines(), 1):
        speaker, text = line.split(". ", 1)[1].split(": ", 1)
        name = speakers.setdefault(speaker, f"Участник {len(speakers) + 1}")
        if rng.random() < 0.22:
            turns.append((name, rng.choice(["Ну", "Так", "М-м", "Сейчас", "Секунду"])))
        if rng.random() < 0.4:
            text = rng.choice(["ну ", "я, я думаю, ", "ээ ", "значит ", ""]) + text[:1].lower() + text[1:]
        if rng.random() < 0.5:
            text = text.replace(",", "").rstrip(".!?")
        turns.append((name, text))
        mapping[i] = len(turns)
    issues = [[mapping[a], mapping[b], topic] for a, b, topic in json.loads(row["answer"])["issues"]]
    return example(row["messages"][0]["content"], turns, issues)


def build(base, destination):
    destination.mkdir(parents=True, exist_ok=True)
    assessments = [line.split("|") for line in Path(__file__).with_name("spoken-assessments.txt")
                   .read_text(encoding="utf-8").splitlines() if line.strip()]
    for split, seed in [("train", 81431), ("validation", 17292)]:
        rng = random.Random(seed)
        original = [json.loads(line) for line in (base / f"selector-{split}.jsonl").read_text(encoding="utf-8").splitlines()]
        rng.shuffle(original)
        system = original[0]["messages"][0]["content"]
        clean_count, noisy_count = (420, 420) if split == "train" else (48, 48)
        rows = original[:clean_count]
        for row in original[clean_count:clean_count + noisy_count]:
            if len(row["messages"][1]["content"]) <= 680:
                rows.append(vary(row, rng))
        for partition, topic, claim, opposing, compatible in assessments:
            if partition != split:
                continue
            for reply, disputed in [(opposing, True), (compatible, False)]:
                for opening in [[], [("А", "Я хотела ещё кое-что обсудить."), ("Б", "Да, слушаю.")]]:
                    turns = opening + [("А", claim), ("Б", reply)]
                    ids = [len(turns) - 1, len(turns), topic]
                    row = example(system, turns, [ids] if disputed else [])
                    rows.extend([row, vary(row, rng)])
        rng.shuffle(rows)
        (destination / f"selector-{split}.jsonl").write_text(
            "".join(json.dumps(row, ensure_ascii=False) + "\n" for row in rows), encoding="utf-8")
        print(split, len(rows))


if __name__ == "__main__":
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("base", type=Path)
    parser.add_argument("destination", type=Path)
    args = parser.parse_args()
    build(args.base, args.destination)
