"""Score a conversational pair classifier on recorder output and reference text."""
import argparse
from itertools import combinations
import json
from pathlib import Path
import sys

import torch
from transformers import AutoTokenizer

sys.path.insert(0,str(Path(__file__).resolve().parents[1]/"training/mobile"))
from train_tiny_relation import PairClassifier


def examples(root):
    def load(f):
        return json.loads(f.read_text())
    for path in sorted((root/"pears").glob("*/reference.json")):
        ref=load(path)
        yield "pears/manual/"+path.parent.name,[(s[2],s[3]) for s in ref["sources"]]
        for mode in ("audio","hybrid","rnnt-hybrid","room","room-rnnt","room-rnnt-q4","room-rnnt-hybrid",
                     "room-rnnt-mixed","room-spatial-hybrid"):
            file=path.with_name(mode+"-turns.json")
            if file.exists():
                yield "pears/"+mode+"/"+path.parent.name,[(t["speakerId"],t["text"]) for t in load(file)]
    for file in sorted((root/"podcast-final").glob("*.json")):
        if not file.name.split("-")[0].isdigit():
            continue
        audio=file.name.endswith(".wav.json")
        rows=load(file)
        if audio:
            rows=rows["turns"]
        yield "podcast/"+("audio/" if audio else "manual/")+file.name.split(".")[0],[(t["speakerId"],t["text"]) for t in rows]
    for prefix,directory in (("esc","natural-train"),("esc2","esc-practice")):
        for row in load(root/directory/"field.json"):
            yield prefix+"/"+row["key"],[(t["speakerId"],t["text"]) for t in row["turns"]]


def main():
    parser=argparse.ArgumentParser(description=__doc__)
    parser.add_argument("root",type=Path)
    parser.add_argument("checkpoint",type=Path)
    parser.add_argument("output",type=Path)
    args=parser.parse_args()
    torch.set_num_threads(2)
    checkpoint=torch.load(args.checkpoint,map_location="cpu",weights_only=True)
    base=args.checkpoint.parent/"base"
    model=PairClassifier(base)
    model.load_state_dict(checkpoint["model"])
    model.eval()
    tokenize=AutoTokenizer.from_pretrained(base,local_files_only=True)
    topics=json.loads((Path(__file__).resolve().parents[3]/"engine/expectations/instructions.json").read_text())["topics"]
    with torch.inference_mode(),args.output.open("w") as output:
        for key,turns in examples(args.root):
            pairs=[(a,b) for a,b in combinations(range(len(turns)),2)
                   if b-a<=8 and turns[a][0]!=turns[b][0]]
            cards=[]
            for i in range(0,len(pairs),24):
                part=pairs[i:i+24]
                batch=tokenize([turns[a][1] for a,b in part],[turns[b][1] for a,b in part],
                               padding=True,truncation=True,max_length=144,return_tensors="pt")
                relation,subject=model(**batch)
                for (a,b),score,topic in zip(part,relation.sigmoid().tolist(),subject.argmax(1).tolist()):
                    cards.append(dict(turns=[a+1,b+1],score=score,topic=topics[topic]))
            print(json.dumps(dict(key=key,cards=cards,threshold=checkpoint["threshold"]),
                             ensure_ascii=False),file=output,flush=True)


if __name__=="__main__":
    main()
