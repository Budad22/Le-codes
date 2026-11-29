"""Count exact evidence pairs and issue types, including extra cards within positive meetings."""
from collections import Counter
import argparse
import json
import sys
from pathlib import Path

sys.path.insert(0, str(Path(__file__).resolve().parents[3]))
from engine.expectations import meeting


def evaluate(cases, predictor):
    hits = correct_type = predictions = expected = failed = 0
    for idx, case in enumerate(cases, 1):
        truth = {tuple(row) for row in case["issues"]}
        try:
            cards = predictor(case["turns"])
        except (ValueError, KeyError, TypeError) as err:
            failed += 1
            print(json.dumps(dict(case=idx, error=str(err)), ensure_ascii=False), flush=True)
            cards = []
        actual = {(*card["evidence"], card["issue"]) for card in cards}
        expected_pairs = Counter(row[:2] for row in truth)
        predicted_pairs = Counter(row[:2] for row in actual)
        hits += sum((expected_pairs & predicted_pairs).values())
        correct_type += len(actual & truth)
        expected += len(truth)
        predictions += len(cards)
        print(json.dumps(dict(case=idx, cards=cards, expected=case["issues"]), ensure_ascii=False), flush=True)
    print(json.dumps(dict(failed=failed, expected=expected, predicted=predictions, matched=hits, matched_type=correct_type,
                          recall_with_type=correct_type/expected if expected else None,
                          precision_with_type=correct_type/predictions if predictions else None)))


if __name__ == "__main__":
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--model")
    parser.add_argument("--adapter")
    parser.add_argument("--port", type=int)
    parser.add_argument("cases", type=Path)
    args = parser.parse_args()
    cases = json.loads(args.cases.read_text())
    if args.port:
        evaluate(cases, lambda turns: meeting.analyze(turns, args.port))
    else:
        from engine.expectations.analyze import analyze, load
        model, tokenizer = load(args.model, adapter_path=args.adapter)
        evaluate(cases, lambda turns: analyze(turns, model, tokenizer))
