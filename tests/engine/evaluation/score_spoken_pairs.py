"""Calibrate mobile pair predictions on validation and evaluate complete field conversations."""
import argparse
from collections import defaultdict
from itertools import combinations
import json
from math import sqrt
from pathlib import Path


def classify(row):
    relation = row["relation"]
    topics = row["topic"]
    weights = [topics.get(str(i), 0) for i in range(9)]
    relation_mass = relation.get("0", 0) + relation.get("1", 0)
    if sum(weights) <= 0 or relation_mass <= 0:
        raise ValueError(f"Missing label probabilities for {row['key']}")
    topic = max(range(1, 9), key=weights.__getitem__)
    positive = relation.get("1", 0) / relation_mass
    subject = weights[topic] / sum(weights)
    return sqrt(positive * subject), topic


def calibrate(rows, target_recall=None):
    candidates = [(classify(row), row["gold"]) for row in rows]
    return calibrate_scores(candidates, target_recall)


def calibrate_scores(candidates, target_recall=None):
    total = sum(label > 0 for _, label in candidates)
    if not total:
        raise ValueError("Validation must contain a labeled disagreement")
    options = []
    for threshold in sorted({p for (p, _), _ in candidates if p > 0} | {1.0}):
        chosen = [(topic, label) for (p, topic), label in candidates if p >= threshold]
        correct = sum(topic == label for topic, label in chosen)
        f1 = 2 * correct / (total + len(chosen))
        options.append((f1, correct, threshold, len(chosen)))
    if target_recall is None:
        best = max(options)
    else:
        # Select on the labeled validation pairs before inspecting any field recordings.
        attainable = [option for option in options if option[1] >= total * target_recall]
        best = max(attainable, key=lambda v: (v[1] / v[3], v[0], v[2])) if attainable else max(
            options, key=lambda v: (v[1], -v[3], v[2]))
    f1, correct, threshold, proposed = best
    return dict(threshold=threshold, correct=correct, proposed=proposed, total=total, f1=f1,
                strict_recall=correct / total, precision=correct / proposed if proposed else 0,
                target_recall=target_recall)


def evaluate(root, rows, topics, mode, threshold):
    mapping = json.loads((root / "audio-mapping.json").read_text())
    found = strict = proposed = negatives_flagged = total = clips = clean = 0
    missing = []
    for path in sorted(root.glob("*/reference.json")):
        ref = json.loads(path.read_text())
        clip = path.parent.name
        turns = ([t[2] for t in ref["sources"]] if mode == "manual" else
                 [t["speakerId"] for t in json.loads(path.with_name("audio-turns.json").read_text())])
        expected = {(a+1, b+1) for a, b in combinations(range(len(turns)), 2)
                    if b-a <= 8 and turns[a] != turns[b]}
        pairs = rows.get(f"pears/{mode}/{clip}", {})
        if set(pairs) != expected:
            missing.append(clip)
            continue
        clips += 1
        alerts = [(pair, topic) for pair, (score, topic) in pairs.items() if score >= threshold]
        proposed += len(alerts)
        clean += int(not ref["gold"])
        negatives_flagged += int(not ref["gold"] and bool(alerts))
        for issue in ref["gold"]:
            total += 1
            matches = []
            for (a, b), topic in alerts:
                aa, bb = ([a], [b]) if mode == "manual" else (
                    mapping[clip]["sources"][str(a)], mapping[clip]["sources"][str(b)])
                sides = [set(side) for side in issue["ids"]]
                if any(sides[i].intersection(aa) and sides[1-i].intersection(bb) for i in (0, 1)):
                    matches.append(topic)
            found += bool(matches)
            strict += (topics.index(issue["topic"]) + 1) in matches
    return dict(clips=clips, pending=missing, gold=total, pairs_found=found, pair_and_topic=strict,
                proposed=proposed, clean_clips=clean, clean_clips_flagged=negatives_flagged)


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("predictions", type=Path)
    parser.add_argument("validation", type=Path)
    parser.add_argument("field_directory", type=Path)
    args = parser.parse_args()
    rows = [json.loads(line) for line in args.predictions.read_text().splitlines() if line.strip()]
    validation = json.loads(args.validation.read_text())
    by_key = {row["key"]: row for row in rows}
    if len(by_key) != len(rows):
        parser.error("Duplicate prediction key")
    calibration = []
    for i, sample in enumerate(validation):
        row = by_key.get(f"validation/{i}")
        if row is None or row["gold"] != sample["label"]:
            parser.error("Validation split incomplete or labels differ")
        calibration.append(row)
    pairs = defaultdict(dict)
    for row in rows:
        if row["key"].startswith("pears/"):
            clip, a, b = row["key"].rsplit("/", 2)
            pairs[clip][int(a), int(b)] = classify(row)
    topics_path = Path(__file__).resolve().parents[3] / "engine/expectations/instructions.json"
    topics = json.loads(topics_path.read_text())["topics"]
    for name, target in [("balanced", None), ("recall_80", .8)]:
        summary = calibrate(calibration, target)
        print(name, "validation", json.dumps(summary))
        for mode in ("manual", "audio"):
            print(name, mode, json.dumps(evaluate(args.field_directory, pairs, topics, mode, summary["threshold"])))


if __name__ == "__main__":
    main()
