"""Evaluate the compact classifier without sending transcripts off the evaluation device."""
import argparse
import importlib.util
import json
import sys
from itertools import combinations
from pathlib import Path

import torch
from transformers import AutoModelForSequenceClassification, AutoTokenizer


def read_pair_input():
    remote = Path(__file__).with_name("pair_input.py")
    if remote.is_file():
        spec = importlib.util.spec_from_file_location("meeting_pair_input",remote)
        module = importlib.util.module_from_spec(spec)
        spec.loader.exec_module(module)
        return module.pair_input
    sys.path.insert(0,str(Path(__file__).resolve().parents[4]))
    from engine.mobile.pair_input import pair_input
    return pair_input


@torch.inference_mode()
def candidates(turns, model, tokenizer, config, prepare):
    speakers = [t.split(":",1)[0].strip() for t in turns]
    pairs = [(a,b) for a,b in combinations(range(len(turns)),2) if speakers[a]!=speakers[b]]
    result = []
    for start in range(0,len(pairs),32):
        batch = pairs[start:start+32]
        claims, contexts = zip(*(prepare(turns,a,b) for a,b in batch))
        encoded = tokenizer(list(claims),list(contexts),padding=True,truncation=True,
                            max_length=160,return_tensors="pt").to(model.device)
        probs = model(**encoded).logits.sigmoid().cpu().tolist()
        for (a,b),scores in zip(batch,probs):
            if "open_threshold" in config:
                if scores[0] < config["open_threshold"]:
                    continue
                scores = scores[1:]
                threshold = min(max(scores), config["extra_topic_threshold"])
            else:
                threshold = config["threshold"]
            for topic,score in zip(config["topics"],scores):
                if score >= threshold:
                    result.append({"evidence":[a+1,b+1],"issue":topic,"score":round(score,4),
                                   "positions":[turns[a],turns[b]]})
    return result


if __name__=="__main__":
    parser=argparse.ArgumentParser(description=__doc__)
    parser.add_argument("model",type=Path)
    parser.add_argument("cases",type=Path)
    args=parser.parse_args()
    config=json.loads((args.model/"meeting.json").read_text(encoding="utf-8"))
    tok=AutoTokenizer.from_pretrained(args.model,local_files_only=True)
    model=AutoModelForSequenceClassification.from_pretrained(args.model,local_files_only=True).eval().to(
        "cuda" if torch.cuda.is_available() else "cpu")
    prepare=read_pair_input()
    total=correct=proposed=0
    for i,row in enumerate(json.loads(args.cases.read_text(encoding="utf-8")),1):
        cards=candidates(row["turns"],model,tok,config,prepare)
        gold={tuple(e) for e in row["issues"]}
        actual={(*card["evidence"],card["issue"]) for card in cards}
        total+=len(gold)
        correct+=len(actual&gold)
        proposed+=len(actual)
        print(json.dumps({"case":i,"expected":row["issues"],"cards":cards},ensure_ascii=False))
    print(json.dumps({"expected":total,"proposed":proposed,"correct":correct,
                      "recall":correct/max(1,total),"precision":correct/max(1,proposed)}))
