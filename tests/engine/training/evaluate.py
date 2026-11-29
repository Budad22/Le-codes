"""Compare the base model and a LoRA adapter on held-out dialogues."""
import argparse
import json
from pathlib import Path

from build_dataset import SYSTEM


def load_cases(directory, fixtures):
    cases = []
    for index, line in enumerate((directory / "test.jsonl").read_text(encoding="utf-8").splitlines(), 1):
        messages = json.loads(line)["messages"]
        target = json.loads(messages[-1]["content"])
        cases.append(("synthetic-test", str(index), messages[:-1], target["evidence"]))
    for fixture in json.loads(fixtures.read_text(encoding="utf-8")):
        turns = "\n".join(f"{index}. {turn}" for index, turn in enumerate(fixture["turns"], 1))
        messages = [{"role": "system", "content": SYSTEM}, {"role": "user", "content": turns}]
        cases.append(("fixture", fixture["id"], messages, fixture["expectedEvidence"]))
    return cases


def parse_answer(output, turn_count):
    try:
        answer = json.loads(output)
    except json.JSONDecodeError:
        return None
    if not isinstance(answer, dict):
        return None
    evidence = answer.get("evidence")
    question = answer.get("question")
    if evidence == [] and "question" in answer and question is None:
        return []
    if (
        isinstance(evidence, list) and len(evidence) == 2
        and all(type(index) is int and 1 <= index <= turn_count for index in evidence)
        and evidence[0] != evidence[1]
        and isinstance(question, str) and question.strip().endswith("?")
    ):
        return sorted(evidence)
    return None


def main():
    from mlx_lm import generate, load
    from mlx_lm.sample_utils import make_sampler

    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--model", required=True)
    parser.add_argument("--adapter", required=True)
    parser.add_argument("--data", type=Path, required=True)
    parser.add_argument("--fixtures", type=Path, required=True)
    args = parser.parse_args()
    cases = load_cases(args.data, args.fixtures)
    for variant, adapter in (("base", None), ("lora", args.adapter)):
        model, tokenizer = load(args.model, adapter_path=adapter)
        sampler = make_sampler(temp=0)
        for split, case, messages, expected in cases:
            prompt = tokenizer.apply_chat_template(messages, tokenize=False, add_generation_prompt=True)
            output = generate(model, tokenizer, prompt=prompt, max_tokens=104, sampler=sampler)
            evidence = parse_answer(output.strip(), len(messages[-1]["content"].splitlines()))
            print(json.dumps({
                "variant": variant,
                "split": split,
                "case": case,
                "expected": expected,
                "parsed": evidence,
                "correct": evidence == expected,
                "output": output.strip(),
            }, ensure_ascii=False), flush=True)
        del model, tokenizer


if __name__ == "__main__":
    main()
