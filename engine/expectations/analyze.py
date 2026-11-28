"""Analyze speaker-labelled Russian text with the local Qwen pair adapter."""
import argparse
import json
from pathlib import Path

from mlx_lm import generate, load
from mlx_lm.sample_utils import make_sampler

from .pairs import LABELS, candidates, messages


def analyze(turns, model, tokenizer):
    issues = []
    for pair in candidates(turns):
        chat = messages(turns, pair)
        prompt = tokenizer.apply_chat_template(chat, tokenize=False, add_generation_prompt=True)
        label = generate(model, tokenizer, prompt=prompt, max_tokens=12,
                         sampler=make_sampler(temp=0)).strip().casefold()
        if label == "нет":
            continue
        if label not in LABELS:
            raise ValueError(f"Неизвестный ответ для пары {pair}: {label!r}")
        issues.append({"evidence": list(pair), "issue": label,
                       "positions": [turns[index-1] for index in pair]})
    return issues


if __name__ == "__main__":
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--model", required=True)
    parser.add_argument("--adapter", required=True)
    parser.add_argument("transcript", type=Path, help="UTF-8 text, one speaker-labelled turn per line")
    args = parser.parse_args()
    turns = [s.strip() for s in args.transcript.read_text().splitlines() if s.strip()]
    print(json.dumps(analyze(turns, *load(args.model, adapter_path=args.adapter)),
                     ensure_ascii=False, indent=2))
