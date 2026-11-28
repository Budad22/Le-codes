"""Evaluate explicit per-pair topic lists against unresolved issues in each conversation."""
import argparse
import json
from pathlib import Path

from build_pair_table import requests
from engine.expectations.meeting import DIRECTORY, complete
from review_pairs import evaluate


def predict(turns, port):
    cards = []
    template = (DIRECTORY / "pair-table.gbnf").read_text(encoding="utf-8")
    for pairs,messages in requests(turns):
        grammar = template.replace('labels (ws "," ws labels)*', ' ws "," ws '.join(["labels"] * len(pairs)))
        raw = complete(port, messages[0]["content"], messages[1]["content"], 384, grammar_text=grammar)
        results = json.loads(raw)["topics"]
        if len(results) != len(pairs):
            raise ValueError("Expected a decision for each indicated pair")
        for pair, labels in zip(pairs, results):
            for label in dict.fromkeys(labels):
                cards.append({"evidence":list(pair),"issue":label})
    return cards


if __name__ == "__main__":
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("cases",type=Path)
    parser.add_argument("--port",type=int,required=True)
    args = parser.parse_args()
    evaluate(json.loads(args.cases.read_text()), lambda turns: predict(turns,args.port))
