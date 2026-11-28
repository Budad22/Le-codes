"""Score a native GGUF with an optional adapter supplied to its llama.cpp server."""
import argparse
import json
from pathlib import Path
import sys

from build_selector import SYSTEM
from review_pairs import evaluate
from engine.expectations.meeting import complete


def predict(turns, port):
    speakers = [t.partition(":")[0].strip() for t in turns]
    numbered = "\n".join(f"{i}. {t}" for i,t in enumerate(turns,1))
    result = complete(port, SYSTEM, numbered, 256, "selector.gbnf")
    cards = []
    for first, second, topic in json.loads(result)["issues"]:
        a, b = sorted((first, second))
        if 1 <= a < b <= len(turns) and speakers[a-1] != speakers[b-1]:
            card = {"evidence":[a,b],"issue":topic}
            if card not in cards:
                cards.append(card)
    return cards


if __name__ == "__main__":
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("cases",type=Path)
    parser.add_argument("--port",type=int,required=True)
    args = parser.parse_args()
    evaluate(json.loads(args.cases.read_text()), lambda turns: predict(turns,args.port))
