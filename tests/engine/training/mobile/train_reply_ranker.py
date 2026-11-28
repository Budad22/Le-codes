"""Fine-tune a pair encoder to select an antecedent or abstain for each spoken reply."""
import argparse
import json
import random
from pathlib import Path

import torch
from transformers import AutoTokenizer
from train_tiny_relation import PairClassifier


def pairs_for_reply(turns):
    last_speaker, reply = turns[-1]
    pairs = []
    for i,(speaker,claim) in enumerate(turns[:-1]):
        if speaker == last_speaker:
            continue
        # Give the model the intervening context while keeping the proposed
        # antecedent and the reply unambiguous. Field evaluation uses this too.
        bridge = " ".join(("А: " if who == speaker else "Б: ") + text[:95]
                          for who,text in turns[i+1:-1][-2:])
        left = claim[:390] + (" [SEP] " + bridge if bridge else "")
        pairs.append((i,left,reply[:450]))
    return pairs


def main():
    parser=argparse.ArgumentParser(description=__doc__)
    parser.add_argument("root",type=Path)
    parser.add_argument("--steps",type=int,default=1100)
    args=parser.parse_args()
    if not torch.cuda.is_available():
        raise RuntimeError("Training requires a CUDA server")
    torch.cuda.set_per_process_memory_fraction(.10,0)
    torch.manual_seed(57290)
    root=args.root;parent=root.parent/"tiny-relation"
    model=PairClassifier(parent/"base")
    state=torch.load(parent/"best.pt",map_location="cpu",weights_only=True)
    model.load_state_dict(state["model"])
    model.encoder.embeddings.word_embeddings.requires_grad_(False)
    model.cuda()
    tok=AutoTokenizer.from_pretrained(parent/"base",local_files_only=True)
    rng=random.Random(57290)
    train,valid=([json.loads(l) for l in (root/(n+".jsonl")).read_text(encoding="utf8").splitlines()]
                 for n in ("train","validation"))
    groups=[[row for row in train if bool(row["anchor"])==positive] for positive in (False,True)]
    def batch(records):
        lists=[pairs_for_reply(row["turns"]) for row in records]
        dataset=[item for values in lists for item in values]
        enc=tok([p[1] for p in dataset],[p[2] for p in dataset],max_length=160,
                truncation=True,padding=True,return_tensors="pt").to("cuda")
        values,topics=model(**enc)
        offset=0;results=[]
        for row,positions in zip(records,lists):
            n=len(positions)
            available=[0]+[i+1 for i,_,_ in positions]
            logits=torch.cat([values.new_zeros(1),values[offset:offset+n]])
            target=available.index(row["anchor"])
            dist=torch.log_softmax(logits,dim=0)
            cost=-dist[target]
            selected=int(logits.argmax())
            if target and row["topic"]>0:
                actual=topics[offset+target-1]
                cost=cost+.5*torch.nn.functional.cross_entropy(actual[None],
                    torch.tensor([row["topic"]-1],device="cuda"))
            predicted_topic=(int(topics[offset+selected-1].argmax())+1) if selected else 0
            results.append((cost,available[selected],predicted_topic))
            offset+=n
        return results
    optimizer=torch.optim.AdamW((v for v in model.parameters() if v.requires_grad),lr=2e-5)
    best=-1.
    for step in range(1,args.steps+1):
        model.train()
        rows=[rng.choice(group) for group in groups for _ in range(2)]
        optimizer.zero_grad(set_to_none=True)
        losses=batch(rows)
        torch.stack([x[0] for x in losses]).mean().backward()
        torch.nn.utils.clip_grad_norm_(model.parameters(),1.)
        optimizer.step()
        if step%100 and step!=args.steps:
            continue
        model.eval();hits=selected=positives=0
        with torch.inference_mode():
            for j in range(0,len(valid),4):
                rows=valid[j:j+4]
                for row,(_,anchor,topic) in zip(rows,batch(rows)):
                    selected+=int(anchor>0)
                    positives+=int(row["anchor"]>0)
                    hits+=int(anchor>0 and row["anchor"]==anchor and (row["topic"]<=0 or row["topic"]==topic))
        score=2*hits/max(1,selected+positives)
        print(json.dumps(dict(step=step,hits=hits,selected=selected,positives=positives,f1=score)),flush=True)
        if score>best:
            best=score
            tmp=root/"best.tmp"
            torch.save(dict(model=model.state_dict(),step=step),tmp)
            tmp.replace(root/"best.pt")


if __name__=="__main__":
    main()
