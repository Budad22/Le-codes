"""Build separate compatibility and subject tasks for two already-selected utterances."""
import argparse
import json
from pathlib import Path
import random
import re

TOPICS = json.loads((Path(__file__).resolve().parents[4] / "engine/expectations/instructions.json").read_text())["topics"]
RELATION = ("Сопоставь две конкретные реплики двух людей в момент разговора. Верни 1, если они содержат "
            "разные сведения, оценки или несовместимые предложения об одном и том же. Слова второго "
            "могут поправлять первого. Верни 0 при простом вопросе без собственной позиции, принятии "
            "предложения, разных предметах, разных обстоятельствах или рассказе каждого о себе. "
            "Если не хватает сведений для уверенного сравнения, верни 0.")
SUBJECT = ("Выбери, в чём разница между двумя позициями. 0 — общего спорного вопроса нет. "
           "1 — когда, порядок или срок. 2 — совершилось ли действие, какой результат нужен. "
           "3 — сколько, сравнительная величина, объём или численность. 4 — цена или оплата. "
           "5 — кто обязан выполнить. 6 — где, куда или откуда. 7 — как, чем, каким способом. "
           "8 — иное различие фактов и оценок, например признак предмета. Верни одну цифру.")
PERSONAL = re.compile(r"\b(?:я|мы|нам|нас|вы|ты|вам|тебя|меня|мне|моя|мой|наша?|твой|ваша?)\b", re.I)


def utterances(first, second):
    return f"Первый собеседник: {first}\nВторой собеседник: {second}"


def record(prompt, a, b, label):
    return {"messages": [{"role": "system", "content": prompt}, {"role": "user", "content": utterances(a, b)}],
            "answer": str(label)}


def build(pairs, xnli, destination):
    destination.mkdir(parents=True, exist_ok=True)
    pool = json.loads(xnli.read_text(encoding="utf-8"))
    random.Random(629).shuffle(pool)
    for split, seed in (("train", 8214), ("validation", 2848)):
        rng = random.Random(seed)
        labeled = json.loads((pairs / (split + ".json")).read_text(encoding="utf-8"))
        rows = []
        for item in labeled:
            a, b, topic = item["a"], item["b"], item["label"]
            if len(a) + len(b) > 620:
                continue
            rows.extend([record(RELATION, a, b, int(topic > 0)), record(SUBJECT, a, b, topic)])
            if topic or rng.random() < .30:
                # Keep a genuine question mark: deleting it can turn a request for information into an assertion.
                first = rng.choice(["", "Ну, ", "Слушай, ", "А вообще "]) + a
                second = rng.choice(["", "Смотри, ", "Ну ", "М-м. "]) + b
                if rng.random() < .5:
                    first, second = first.replace(",", ""), second.replace(",", "")
                rows.append(record(SUBJECT, first, second, topic))
                if item["source"] != "selector":
                    rows.append(record(RELATION, first, second, int(topic > 0)))
        if split == "train":
            counts = [0, 0]
            for row in pool:
                a, b = row["premise"], row["hypothesis"]
                if max(len(a),len(b)) > 270 or min(len(a),len(b)) < 12 or PERSONAL.search(a+" "+b) or "?" in a+b:
                    continue
                answer = int(row["label"] == 2)
                if counts[answer] >= 550:
                    continue
                a, b = (re.sub(r"\s+([.!,:])", r"\1", s).strip() for s in (a,b))
                rows.append(record(RELATION, a, b, answer))
                counts[answer] += 1
                if min(counts) == 550:
                    break
            print("XNLI training only", counts)
        rng.shuffle(rows)
        if split == "validation":
            rows = rows[:180]
        with (destination / f"selector-{split}.jsonl").open("w", encoding="utf-8") as f:
            for row in rows:
                f.write(json.dumps(row,ensure_ascii=False)+"\n")
        print(split,len(rows))


if __name__ == "__main__":
    cli=argparse.ArgumentParser(description=__doc__)
    cli.add_argument("pairs",type=Path)
    cli.add_argument("xnli",type=Path)
    cli.add_argument("destination",type=Path)
    args=cli.parse_args()
    build(args.pairs,args.xnli,args.destination)
