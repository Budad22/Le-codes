"""Score sentence-selection predictions per complete field clip without counting duplicate cards as hits."""
import argparse
import json
from pathlib import Path


def score(rows, examples, *, allow_partial=False):
    totals = dict(clips=0, gold=0, pair_found=0, pair_and_topic=0, cards=0,
                  clean_clips=0, clean_flagged=0)
    missing = []
    for key, turns, issues in examples:
        if key not in rows:
            missing.append(key)
            continue
        totals["clips"] += 1
        cards = rows[key]["evidence"]
        totals["cards"] += len(cards)
        totals["clean_clips"] += int(not issues)
        totals["clean_flagged"] += int(not issues and bool(cards))
        for sides, subject in issues:
            totals["gold"] += 1
            topics = set()
            left, right = map(set, sides)
            for card in cards:
                a, b = (set(turns[i]) for i in card["turns"])
                if (a & left and b & right) or (a & right and b & left):
                    topics.add(card["topic"])
            totals["pair_found"] += bool(topics)
            totals["pair_and_topic"] += subject in topics
    if missing and not allow_partial:
        raise ValueError(f"Missing {len(missing)} clips, starting with {missing[0]}")
    return {**totals, "missing": len(missing)}


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("root", type=Path)
    parser.add_argument("predictions", type=Path)
    parser.add_argument("--partial", action="store_true")
    args = parser.parse_args()
    data = [json.loads(line) for line in args.predictions.read_text().splitlines()]
    rows = {v["key"]: v for v in data}
    if len(data) != len(rows):
        raise ValueError("Duplicate predictions")
    root = args.root
    for mode in ("hybrid", "audio", "manual"):
        mapping = (json.loads((root / "separate" / (mode + "-mapping.json")).read_text())
                   if mode != "manual" else None)
        examples = []
        for path in sorted((root / "pears").glob("*/reference.json")):
            ref = json.loads(path.read_text())
            name = path.parent.name
            turns = ({int(k): v for k, v in mapping[name]["sources"].items()} if mapping is not None
                     else {i+1: [i+1] for i in range(len(ref["sources"]))})
            issues = [(issue["ids"], issue["topic"]) for issue in ref["gold"]]
            examples.append((f"pears/{mode}/{name}", turns, issues))
        print(mode, score(rows, examples, allow_partial=args.partial))
    for name, directory in (("esc", "natural-train"), ("esc2", "esc-practice")):
        examples = []
        for v in json.loads((root / directory / "field.json").read_text()):
            turns = {i+1: [i+1] for i in range(len(v["turns"]))}
            issues = [(v["sides"], v["topic"])] if v["sides"] else []
            examples.append((name + "/" + v["key"], turns, issues))
        print(name, score(rows, examples, allow_partial=args.partial))
    mixed = [v for k, v in rows.items() if k.startswith("mixed-validation/")]
    print("mixed-validation", dict(samples=len(mixed), positives=sum(v["gold"] != "0" for v in mixed),
          correct_evidence_and_topic=sum(v["gold"] == v["predicted"] != "0" for v in mixed),
          proposed=sum(v["predicted"] != "0" for v in mixed)))


if __name__ == "__main__":
    main()
