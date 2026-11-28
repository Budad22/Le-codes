"""Train a backward link from a reply to the other speaker's disputed statement."""
import argparse
from collections import Counter
import json
from pathlib import Path
import random

HERE = Path(__file__).resolve().parent
SYSTEM = ("Читай последнюю реплику Б в контексте. Если она поправляет или оспаривает конкретное утверждение "
          "собеседника А, верни его номер и тему. Расхождение может касаться одного факта, оценки, предложения "
          "или договорённости. Б может спорить без слова «нет». Поддержка, переспрос, самопоправка и новый "
          "предмет дают пустой список. Тема: срок, результат, количество, стоимость, ответственный, место, "
          "способ, другое. Для каждой подтверждённой пары верни [номер реплики А,тема] внутри общего массива.")
ASIDES = {
    "train": ["А я ещё хотел фотографии разобрать.", "Секунду, закрою окно.", "Так, продолжаем.",
              "Я на минутку отвлёкся.", "Мы про это сегодня ещё не говорили.", "Ты меня хорошо слышишь?"],
    "validation": ["Я сейчас на громкую поставлю.", "Хорошо, я уже записываю."],
}


def prompt(lines):
    last = lines[-1][0]
    history = [f"{i}. {'Б' if who == last else 'А'}: {text}" for i, (who, text) in enumerate(lines[:-1], 1)]
    return "\n".join(history + ["Последняя реплика Б: " + lines[-1][1]])


def build(events, destination):
    destination.mkdir(exist_ok=True, parents=True)
    seen = set()
    for split in ["validation", "train"]:
        rng = random.Random(5923 if split == "train" else 964)
        rows = []

        def add(lines, links):
            if not lines or not any(who != lines[-1][0] for who, _ in lines[:-1]):
                return
            content = prompt(lines)
            if content in seen or len(content) > 820:
                return
            seen.add(content)
            answer = json.dumps(links, ensure_ascii=False, separators=(",", ":"))
            rows.append({"messages": [{"role": "system", "content": SYSTEM}, {"role": "user", "content": content}],
                         "answer": answer})

        authored = []
        for filename in ["spoken-assessments", "factual-contrasts", "anchored-replies"]:
            for line in (HERE / (filename + ".txt")).read_text(encoding="utf-8").splitlines():
                part, category, claim, rebuttal, compatible = line.split("|")
                if part == split:
                    authored.append((category, claim, rebuttal, compatible))
        for category, claim, rebuttal, compatible in authored:
            rivals = [item for item in authored if category != item[0]]
            for variation in range(9):
                other, other_reply = rng.choice(rivals)[1:3]
                prior = [(0, other), (1, rng.choice(ASIDES[split]))] if variation % 3 else []
                idx = len(prior) + 1
                prior.append((0, claim))
                if variation % 2:
                    prior += [(1, rng.choice(ASIDES[split])), (0, rng.choice(ASIDES[split]))]
                if variation % 4 == 2:
                    prior.append((0, other))
                add(prior + [(1, rebuttal)], [[idx, category]])
                add(prior + [(1, compatible)], [])
                if variation % 3 == 0:
                    # B corrects B's own assertion while A discusses a different subject.
                    add([(1, claim), (0, other), (1, rebuttal)], [])
                elif variation % 3 == 1:
                    first = next(i for i, (_, text) in enumerate(prior, 1) if text == other)
                    rival_topic = next(t for t, c, _, _ in rivals if c == other)
                    add(prior + [(1, other_reply)], [[first, rival_topic]])

        data = [json.loads(s) for s in (events / f"selector-{split}.jsonl").read_text().splitlines()]
        rng.shuffle(data)
        for d in data:
            issues = json.loads(d["answer"])["issues"]
            lines = [line.split(". ", 1)[1].split(": ", 1) for line in d["messages"][1]["content"].splitlines()]
            # The four-field task annotates onset even if the issue closes later.
            # Legacy labels only guarantee that the explicitly identified pairs are valid.
            onset = d["messages"][0]["content"].startswith("Найди моменты,")
            positions = {}
            for a, b, topic, *_ in issues:
                first, last = sorted((a, b))
                if lines[first-1][0] != lines[last-1][0]:
                    positions.setdefault(last, []).append((first, topic))
            for last in range(2, len(lines) + 1):
                if last not in positions and (not onset or rng.random() > .10):
                    continue
                start = max(1, last-7)
                links = [[first-start+1, topic] for first, topic in positions.get(last, []) if first >= start]
                if last not in positions or links:
                    add(lines[start-1:last], links)
        rng.shuffle(rows)
        positive = [d for d in rows if d["answer"] != "[]"]
        negative = [d for d in rows if d["answer"] == "[]"]
        size = min(len(positive), len(negative), 100 if split == "validation" else 1750)
        chosen = positive[:size] + negative[:size]
        rng.shuffle(chosen)
        if not chosen:
            raise ValueError("Empty split " + split)
        (destination / f"selector-{split}.jsonl").write_text(
            "".join(json.dumps(row, ensure_ascii=False) + "\n" for row in chosen), encoding="utf-8")
        print(split, len(chosen), dict(Counter(row["answer"] == "[]" for row in chosen)))


if __name__ == "__main__":
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("events", type=Path)
    parser.add_argument("destination", type=Path)
    args = parser.parse_args()
    build(args.events, args.destination)
