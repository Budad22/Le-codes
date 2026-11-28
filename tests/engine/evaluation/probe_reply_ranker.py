"""Evaluate the deployed decision rule of the experimental reply ranker on field transcripts."""
import argparse
import json
from pathlib import Path

import torch
from transformers import AutoTokenizer

from probe_tiny_relation import PairClassifier, examples
from train_reply_ranker import pairs_for_reply


def score_replies(turns, model, tokenizer, topics):
    cards = []
    for end in range(1, len(turns)):
        start = max(0, end - 7)
        candidates = pairs_for_reply(turns[start:end + 1])
        if not candidates:
            continue
        encoded = tokenizer([left for _, left, _ in candidates],
                            [right for _, _, right in candidates],
                            max_length=160, truncation=True, padding=True, return_tensors="pt")
        relation, subject = model(**encoded)
        logits = torch.cat([relation.new_zeros(1), relation])
        choice = int(logits.argmax())
        if choice:
            i = choice - 1
            cards.append(dict(turns=[start + candidates[i][0] + 1, end + 1],
                              topic=topics[int(subject[i].argmax())],
                              score=float(logits.softmax(0)[choice])))
    return cards


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    for name in ("root", "checkpoint", "base", "output"):
        parser.add_argument(name, type=Path)
    args = parser.parse_args()
    torch.set_num_threads(2)
    model = PairClassifier(args.base)
    model.load_state_dict(torch.load(args.checkpoint, map_location="cpu", weights_only=True)["model"])
    model.eval()
    tokenizer = AutoTokenizer.from_pretrained(args.base, local_files_only=True)
    config = Path(__file__).resolve().parents[3] / "engine/expectations/instructions.json"
    topics = json.loads(config.read_text())["topics"]
    with args.output.open("w") as out, torch.inference_mode():
        for key, turns in examples(args.root):
            cards = score_replies(turns, model, tokenizer, topics)
            # score_replies already applies the trained null option per reply.
            print(json.dumps(dict(key=key, cards=cards, threshold=0), ensure_ascii=False), file=out)


if __name__ == "__main__":
    main()
