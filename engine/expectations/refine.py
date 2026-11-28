"""Use explicit interrogatives as additional evidence for the generated topic."""
import json
import re
from pathlib import Path

RULES = [(topic, re.compile(pattern, re.IGNORECASE)) for topic, pattern in
         json.loads(Path(__file__).with_name("question-topics.json").read_text(encoding="utf-8"))]


def refine(card):
    question = card["question"].strip()
    for topic, pattern in RULES:
        if pattern.search(question):
            return {**card, "issue": topic}
    return card
