"""Train a compact Russian-English cross-encoder to score a pair of conversational turns."""
import argparse
import json
import random
from pathlib import Path

import torch
from torch import nn
from transformers import AutoModel, AutoTokenizer


class PairClassifier(nn.Module):
    def __init__(self, base):
        super().__init__()
        self.encoder = AutoModel.from_pretrained(base, local_files_only=True)
        self.dropout = nn.Dropout(.12)
        size = self.encoder.config.hidden_size
        self.relation = nn.Linear(size, 1)
        self.subject = nn.Linear(size, 8)

    def forward(self, input_ids, attention_mask, token_type_ids):
        features = self.encoder(input_ids=input_ids, attention_mask=attention_mask,
                                token_type_ids=token_type_ids).last_hidden_state[:, 0]
        features = self.dropout(features)
        return self.relation(features).squeeze(-1), self.subject(features)


def calibration(probabilities, truth):
    scored = sorted(zip(probabilities,truth),reverse=True)
    positives = sum(truth)
    best = (0., 1.)
    hits = 0
    for i,(prob,label) in enumerate(scored,1):
        hits += label
        if i < len(scored) and prob == scored[i][0]:
            continue
        best = max(best,(2*hits / max(1,positives+i),prob))
    return best


def main():
    parser = argparse.ArgumentParser()
    parser.add_argument("root",type=Path)
    parser.add_argument("--steps",type=int,default=1100)
    args=parser.parse_args()
    if not torch.cuda.is_available():
        raise RuntimeError("Training requires a CUDA server")
    root=args.root
    train,valid=([json.loads(line) for line in (root/(name+'.jsonl')).read_text(encoding='utf-8').splitlines()]
                 for name in ('train','validation'))
    torch.manual_seed(9183)
    rng=random.Random(9183)
    tokenizer=AutoTokenizer.from_pretrained(root/'base',local_files_only=True)
    model=PairClassifier(root/'base').cuda()
    model.encoder.embeddings.word_embeddings.requires_grad_(False)
    optimizer=torch.optim.AdamW((p for p in model.parameters() if p.requires_grad),lr=3e-5)
    groups=[[r for r in train if r['positive']==label] for label in (False,True)]
    def batch(rows):
        encoded=tokenizer([r['left'] for r in rows],[r['right'] for r in rows],
                          max_length=144,truncation=True,padding=True,return_tensors='pt').to('cuda')
        scores,topics=model(**encoded)
        y=torch.tensor([r['positive'] for r in rows],dtype=torch.float32,device='cuda')
        t=torch.tensor([r['topic']-1 if r['topic']>0 else -100 for r in rows],device='cuda')
        return scores,topics,y,t
    best=-1.
    for step in range(1,args.steps+1):
        model.train()
        rows=[rng.choice(g) for g in groups for _ in range(4)]
        scores,topics,y,t=batch(rows)
        objective=nn.functional.binary_cross_entropy_with_logits(scores,y)
        if (t!=-100).any():
            objective=objective+.6*nn.functional.cross_entropy(topics,t)
        optimizer.zero_grad(set_to_none=True)
        objective.backward()
        nn.utils.clip_grad_norm_(model.parameters(),1.)
        optimizer.step()
        if step%100 and step!=args.steps:
            continue
        model.eval()
        probabilities=[];truth=[];correct=known=0
        with torch.inference_mode():
            for i in range(0,len(valid),8):
                scores,topics,y,t=batch(valid[i:i+8])
                probabilities+=scores.sigmoid().tolist();truth+=y.tolist()
                correct+=int(((topics.argmax(1)==t)&(t>=0)).sum())
                known+=int((t>=0).sum())
        f1,cut=calibration(probabilities,truth)
        quality=f1*(.5+.5*correct/max(1,known))
        print(json.dumps(dict(step=step,f1=f1,threshold=cut,topic_correct=correct,known=known)),flush=True)
        if quality>best:
            best=quality
            tmp=root/'best.tmp'
            torch.save(dict(model=model.state_dict(),threshold=cut,step=step),tmp)
            tmp.replace(root/'best.pt')


if __name__=='__main__':
    main()
