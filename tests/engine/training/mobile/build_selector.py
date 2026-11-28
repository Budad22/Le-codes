"""Build chat supervision, separating original conversation families before augmentation."""
import argparse
import json
import random
import sys
from pathlib import Path

sys.path.insert(0, str(Path(__file__).resolve().parents[1]))
from build_pairs import ROWS

SYSTEM = json.loads((Path(__file__).resolve().parents[4] / "engine/expectations/instructions.json").read_text(encoding="utf-8"))["selector"]
ROOT = Path(__file__).resolve().parent


def examples(rows, seed):
    rng = random.Random(seed)
    for i, row in enumerate(rows):
        topic, a, b, yes = row
        other_topic, x, y, _ = next(r for r in rows[i+1:]+rows[:i] if r[0] != topic)
        aside = rng.choice(["Я себе запишу.", "Минутку, открою переписку.", "Да, я слушаю."])
        accept = rng.choice(["Хорошо, тогда берём твой вариант.", "Ладно, меня устраивает то, что ты предлагаешь."])
        cases = [
            ([a,b], [[1,2,topic]]), ([a,yes], []), ([a,x], []),
            ([a,aside,aside,b], [[1,4,topic]]), ([a,b,accept], []),
            ([a,b,"Я услышала, но мне по-прежнему нужен мой вариант."], [[1,2,topic]]),
            ([a,b,x,y], [[1,2,topic],[3,4,other_topic]]),
            ([a,b,accept,y,x], [[4,5,other_topic]]),
            ([a,"Уточню и вернусь с ответом."], []),
        ]
        for turns, issues in cases:
            speakers = rng.choice([("А","Б"), ("Б","А")])
            dialog = "\n".join(f"{j+1}. {speakers[j%2]}: {t}" for j,t in enumerate(turns))
            yield {"messages":[{"role":"system","content":SYSTEM},{"role":"user","content":dialog}],
                   "answer":json.dumps({"issues":issues},ensure_ascii=False,separators=(",",":"))}


def natural_examples():
    for line in (ROOT / "selector-conversations.jsonl").read_text(encoding="utf-8").splitlines():
        case = json.loads(line)
        text = "\n".join(f"{i}. {turn}" for i, turn in enumerate(case["turns"], 1))
        yield {"messages": [{"role": "system", "content": SYSTEM}, {"role": "user", "content": text}],
               "answer": json.dumps({"issues": case["issues"]}, ensure_ascii=False, separators=(",", ":"))}


def main(out, include_natural):
    rows = [r.split("|") for r in ROWS + (ROOT/"natural-contrasts.txt").read_text().splitlines()]
    rng = random.Random(19471)
    rng.shuffle(rows)
    for split, group in [("train",rows[12:]),("validation",rows[:12])]:
        data = list(examples(group, 144))
        if split == "train" and include_natural:
            data.extend(natural_examples())
        rng.shuffle(data)
        (out/f"selector-{split}.jsonl").write_text("".join(json.dumps(d,ensure_ascii=False)+"\n" for d in data),encoding="utf-8")


if __name__ == "__main__":
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("output", type=Path)
    parser.add_argument("--include-natural", action="store_true")
    args = parser.parse_args()
    main(args.output, args.include_natural)
