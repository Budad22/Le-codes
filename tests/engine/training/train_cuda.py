"""Train and evaluate the meeting-analysis LoRA adapter on an NVIDIA GPU."""
import argparse
import json
from pathlib import Path

import torch
from peft import LoraConfig, get_peft_model
from transformers import AutoModelForCausalLM, AutoTokenizer, set_seed

from evaluate import load_cases, parse_answer


MODEL = "Qwen/Qwen2.5-0.5B-Instruct"
REVISION = "7ae557604adf67be50417f59c2c2f167def9a775"


def training_batch(tokenizer, rows):
    inputs = []
    targets = []
    for messages in rows:
        prompt = tokenizer.apply_chat_template(messages[:-1], tokenize=False, add_generation_prompt=True)
        full = tokenizer.apply_chat_template(messages, tokenize=False)
        prompt_ids = tokenizer.encode(prompt, add_special_tokens=False)
        full_ids = tokenizer.encode(full, add_special_tokens=False)
        if full_ids[:len(prompt_ids)] != prompt_ids or not len(prompt_ids) < len(full_ids) <= 512:
            raise ValueError("Unexpected chat template or sequence length")
        inputs.append(full_ids)
        targets.append([-100] * len(prompt_ids) + full_ids[len(prompt_ids):])

    width = max(map(len, inputs))
    return {
        "input_ids": torch.tensor([ids + [tokenizer.pad_token_id] * (width - len(ids)) for ids in inputs], device="cuda"),
        "attention_mask": torch.tensor([[1] * len(ids) + [0] * (width - len(ids)) for ids in inputs], device="cuda"),
        "labels": torch.tensor([ids + [-100] * (width - len(ids)) for ids in targets], device="cuda"),
    }


@torch.inference_mode()
def evaluate(model, tokenizer, cases, variant, log):
    model.eval()
    correct_by_split = {}
    for split, case, messages, expected in cases:
        prompt = tokenizer.apply_chat_template(messages, tokenize=False, add_generation_prompt=True)
        tokens = tokenizer(prompt, add_special_tokens=False, return_tensors="pt").to("cuda")
        output_ids = model.generate(**tokens, max_new_tokens=104, do_sample=False)
        output = tokenizer.decode(output_ids[0, tokens.input_ids.shape[-1]:], skip_special_tokens=True).strip()
        evidence = parse_answer(output, len(messages[-1]["content"].splitlines()))
        correct = evidence == expected
        row = {"variant": variant, "split": split, "case": case, "expected": expected,
               "parsed": evidence, "correct": correct, "output": output}
        log.write(json.dumps(row, ensure_ascii=False) + "\n")
        count, total = correct_by_split.get(split, (0, 0))
        correct_by_split[split] = (count + correct, total + 1)
    print(variant, correct_by_split, flush=True)


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--data", type=Path, required=True)
    parser.add_argument("--fixtures", type=Path, required=True)
    parser.add_argument("--output", type=Path, required=True)
    parser.add_argument("--model-dir", type=Path)
    parser.add_argument("--steps", type=int, default=160)
    args = parser.parse_args()
    if not torch.cuda.is_available():
        raise RuntimeError("CUDA GPU is unavailable")
    if args.steps < 1:
        parser.error("--steps must be positive")
    args.output.mkdir(parents=True, exist_ok=False)
    set_seed(17)
    source = str(args.model_dir) if args.model_dir else MODEL
    options = {"local_files_only": True} if args.model_dir else {"revision": REVISION}
    tokenizer = AutoTokenizer.from_pretrained(source, **options)
    model = AutoModelForCausalLM.from_pretrained(source, dtype=torch.bfloat16, **options).to("cuda")
    cases = load_cases(args.data, args.fixtures)
    rows = [json.loads(line)["messages"] for line in (args.data / "train.jsonl").read_text(encoding="utf-8").splitlines()]
    with (args.output / "predictions.jsonl").open("w", encoding="utf-8") as log:
        evaluate(model, tokenizer, cases, "base", log)
        log.flush()
        tune = LoraConfig(
            task_type="CAUSAL_LM", r=8, lora_alpha=160, lora_dropout=0,
            target_modules=["q_proj", "v_proj"], layers_to_transform=list(range(model.config.num_hidden_layers - 8, model.config.num_hidden_layers)),
            layers_pattern="layers",
        )
        model = get_peft_model(model, tune)
        model.print_trainable_parameters()
        model.train()
        optimizer = torch.optim.Adam((p for p in model.parameters() if p.requires_grad), lr=1e-4)
        training_indices = torch.Generator().manual_seed(17)
        for step in range(1, args.steps + 1):
            indices = torch.randperm(len(rows), generator=training_indices)[:2]
            batch = training_batch(tokenizer, [rows[index] for index in indices.tolist()])
            optimizer.zero_grad(set_to_none=True)
            loss = model(**batch, use_cache=False).loss
            if not loss.isfinite():
                raise RuntimeError(f"Non-finite loss at step {step}")
            loss.backward()
            optimizer.step()
            if step == 1 or step % 10 == 0 or step == args.steps:
                print(f"step={step}/{args.steps} loss={loss.item():.4f}", flush=True)
        model.save_pretrained(args.output / "adapter")
        evaluate(model, tokenizer, cases, "lora", log)


if __name__ == "__main__":
    main()
