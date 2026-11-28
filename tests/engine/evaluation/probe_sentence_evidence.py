"""Run a local llama.cpp evidence adapter on labeled pairs and complete field turns."""
import argparse
from itertools import combinations
import json
from pathlib import Path
import sys
import urllib.request

sys.path.insert(0, str(Path(__file__).resolve().parents[1] / "training/mobile"))
from build_evidence_selector import PROMPT, question, sentences
from build_spoken_pair import TOPICS


def complete(endpoint, messages, left_count, right_count):
    labels = lambda count: "[" + "".join(map(str, range(1, count + 1))) + "]"
    grammar = f'root ::= "0" | {labels(left_count)} "," {labels(right_count)} "," [1-8]'
    request = dict(messages=messages, grammar=grammar, temperature=0, seed=42, max_tokens=12,
                   lora=[dict(id=0, scale=1)])
    req = urllib.request.Request(endpoint, data=json.dumps(request).encode(),
                                 headers={"Content-Type": "application/json"})
    with urllib.request.urlopen(req, timeout=180) as response:
        choice = json.load(response)["choices"][0]
    if choice["finish_reason"] != "stop":
        raise RuntimeError("Model output was truncated")
    return choice["message"]["content"].strip()


def predict(endpoint, turns, output, done, key):
    if key in done:
        return
    evidence = []
    for a, b in combinations(range(len(turns)), 2):
        if b - a > 8 or turns[a][0] == turns[b][0]:
            continue
        first, second = (sentences(turns[i][1]) for i in (a, b))
        for i in range(0, len(first), 3):
            for j in range(0, len(second), 3):
                left, right = first[i:i+3], second[j:j+3]
                messages = [dict(role="system", content=PROMPT), dict(role="user", content=question(left, right))]
                answer = complete(endpoint, messages, len(left), len(right))
                if answer == "0":
                    continue
                x, y, t = map(int, answer.split(","))
                evidence.append(dict(turns=[a+1, b+1], sentences=[i+x, j+y],
                                     quotes=[left[x-1], right[y-1]], topic=TOPICS[t-1]))
    with output.open("a", encoding="utf-8") as handle:
        print(json.dumps(dict(key=key, evidence=evidence), ensure_ascii=False), file=handle)
    done.add(key)


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("directory", type=Path, help="Evaluation material directory")
    parser.add_argument("port", type=int)
    parser.add_argument("output", type=Path)
    args = parser.parse_args()
    root = args.directory
    existing = args.output.read_text().splitlines() if args.output.exists() else []
    done = {json.loads(line)["key"] for line in existing}
    endpoint = f"http://127.0.0.1:{args.port}/v1/chat/completions"
    for mode in ("hybrid", "audio", "manual"):
        for path in sorted((root / "pears").glob("*/reference.json")):
            if mode == "manual":
                turns = [(s[2], s[3]) for s in json.loads(path.read_text())["sources"]]
            else:
                rows = json.loads(path.with_name(mode + "-turns.json").read_text())
                turns = [(s["speakerId"], s["text"]) for s in rows]
            predict(endpoint, turns, args.output, done, f"pears/{mode}/{path.parent.name}")
    for name, directory in (("esc", "natural-train"), ("esc2", "esc-practice")):
        for sample in json.loads((root / directory / "field.json").read_text()):
            turns = [(s["speakerId"], s["text"]) for s in sample["turns"]]
            predict(endpoint, turns, args.output, done, name + "/" + sample["key"])
    for i, sample in enumerate(json.loads((root / "encoder-check/validation.json").read_text())):
        predict(endpoint, [("A", sample["a"]), ("B", sample["b"])], args.output, done, f"validation/{i}")
    mixed = root / "evidence-selector/selector-validation.jsonl"
    for i, line in enumerate(mixed.read_text().splitlines()):
        key = f"mixed-validation/{i}"
        if key in done:
            continue
        sample = json.loads(line)
        lines = sample["messages"][1]["content"].splitlines()
        counts = [sum(s.startswith(speaker) for s in lines) for speaker in ("А", "Б")]
        answer = complete(endpoint, sample["messages"], *counts)
        with args.output.open("a", encoding="utf-8") as handle:
            print(json.dumps(dict(key=key, predicted=answer, gold=sample["answer"])), file=handle)


if __name__ == "__main__":
    main()
