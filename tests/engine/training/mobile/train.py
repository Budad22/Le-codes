"""Fit the compact meeting classifier on CUDA and select a threshold on validation only."""
import argparse
import json
from pathlib import Path

import torch
from transformers import AutoModelForSequenceClassification, AutoTokenizer

TOPICS = ["срок", "результат", "количество", "стоимость", "ответственный", "место", "способ"]


def load_rows(path, tokenizer):
    rows = json.loads(path.read_text(encoding="utf-8"))
    tokens = tokenizer([r[0] for r in rows], [r[1] for r in rows], padding="max_length",
                       truncation=True, max_length=160, return_tensors="pt")
    labels = torch.tensor([[float(topic in r[2]) for topic in TOPICS] for r in rows])
    return tokens, labels


def batches(tokens, labels, order, size):
    for indices in order.split(size):
        yield {k: v[indices].cuda() for k, v in tokens.items()}, labels[indices].cuda()


@torch.inference_mode()
def validate(model, data):
    tokens, truth = data
    model.eval()
    scores = torch.cat([
        model(**inputs).logits.float().cpu().sigmoid()
        for inputs, _ in batches(tokens, truth, torch.arange(len(truth)), 64)
    ])
    best = None
    for threshold in [n/100 for n in range(10, 91, 5)]:
        guesses = scores >= threshold
        tp = (guesses & truth.bool()).sum().item()
        f1 = 2*tp / max(1, guesses.sum().item() + truth.sum().item())
        if best is None or f1 > best[0]:
            best = (f1, threshold)
    return best


if __name__ == "__main__":
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("directory", type=Path)
    parser.add_argument("--epochs", type=int, default=8)
    parser.add_argument("--output", default="adapter")
    args = parser.parse_args()
    root = args.directory
    if not torch.cuda.is_available():
        raise SystemExit("Для обучения требуется CUDA")
    torch.manual_seed(83)
    tokenizer = AutoTokenizer.from_pretrained(root/"base", local_files_only=True)
    model = AutoModelForSequenceClassification.from_pretrained(
        root/"base", local_files_only=True, num_labels=len(TOPICS),
        problem_type="multi_label_classification",
        id2label=dict(enumerate(TOPICS)), label2id={k:i for i,k in enumerate(TOPICS)}
    ).cuda()
    train, valid = [load_rows(root/"data"/(split+".json"),tokenizer) for split in ("train","valid")]
    tokens, truth = train
    optimizer = torch.optim.AdamW(model.parameters(), lr=4e-5)
    best_f1 = -1
    for epoch in range(args.epochs):
        model.train()
        losses = []
        for inputs, target in batches(tokens, truth, torch.randperm(len(truth)), 32):
            optimizer.zero_grad(set_to_none=True)
            logits = model(**inputs).logits
            loss = torch.nn.functional.binary_cross_entropy_with_logits(
                logits, target, pos_weight=torch.full((len(TOPICS),), 4., device=logits.device))
            loss.backward()
            torch.nn.utils.clip_grad_norm_(model.parameters(), 1.)
            optimizer.step()
            losses.append(loss.item())
        f1, threshold = validate(model, valid)
        print(f"epoch={epoch+1} loss={sum(losses)/len(losses):.4f} validation_f1={f1:.4f} threshold={threshold:.2f}", flush=True)
        if f1 > best_f1:
            best_f1 = f1
            output = root/args.output
            model.save_pretrained(output)
            tokenizer.save_pretrained(output)
            (output/"meeting.json").write_text(json.dumps({"topics":TOPICS,"threshold":threshold},ensure_ascii=False),encoding="utf-8")
