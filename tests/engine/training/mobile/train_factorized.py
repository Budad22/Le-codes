"""Train open-conflict and subject-of-disagreement logits with separate supervision on CUDA."""
import argparse
import json
from pathlib import Path

import torch
from transformers import AutoModelForSequenceClassification, AutoTokenizer

from train import TOPICS


def dataset(tokenizer, path):
    rows=json.loads(path.read_text(encoding="utf-8"))
    encoded=tokenizer([r[0] for r in rows],[r[1] for r in rows],padding="max_length",
                      truncation=True,max_length=160,return_tensors="pt")
    targets=torch.tensor([[float(r[2]),*[float(t in r[3]) for t in TOPICS]] for r in rows])
    return encoded,targets


def batch(data, indices):
    tokens,labels=data
    return {k:v[indices].cuda() for k,v in tokens.items()},labels[indices].cuda()


@torch.inference_mode()
def validation(model, data):
    model.eval()
    preds=[]
    for idx in torch.arange(len(data[1])).split(64):
        tokens,_=batch(data,idx)
        preds.append(model(**tokens).logits.sigmoid().cpu())
    probs=torch.cat(preds)
    truth=(data[1][:,:1].bool() & data[1][:,1:].bool())
    axes=probs[:,1:]
    # An open pair always receives the best-supported topic. Other topics require independent support.
    top=torch.nn.functional.one_hot(axes.argmax(1),len(TOPICS)).bool()
    best=(-1.,0,0)
    for opening in [.25,.4,.55,.7,.85]:
        for extra in [.65,.8,.95]:
            predicted=(probs[:,:1]>=opening) & (top | (axes>=extra))
            f1=(2*(predicted & truth).sum()/(predicted.sum()+truth.sum()).clamp(min=1)).item()
            if f1>best[0]:
                best=(f1,opening,extra)
    return best


if __name__=="__main__":
    parser=argparse.ArgumentParser(description=__doc__)
    parser.add_argument("root",type=Path)
    parser.add_argument("--epochs",type=int,default=7)
    args=parser.parse_args()
    if not torch.cuda.is_available():raise SystemExit("Для обучения требуется CUDA")
    torch.manual_seed(913)
    tok=AutoTokenizer.from_pretrained(args.root/"base",local_files_only=True)
    labels=["open",*TOPICS]
    model=AutoModelForSequenceClassification.from_pretrained(
        args.root/"base",local_files_only=True,num_labels=len(labels),id2label=dict(enumerate(labels)),
        label2id={k:i for i,k in enumerate(labels)}).cuda()
    train,valid=[dataset(tok,args.root/"data-v2"/(name+".json")) for name in ("train","valid")]
    optimizer=torch.optim.AdamW(model.parameters(),lr=2e-5)
    best=-1
    for epoch in range(args.epochs):
        model.train()
        losses=[]
        for idx in torch.randperm(len(train[1])).split(32):
            tokens,target=batch(train,idx)
            optimizer.zero_grad(set_to_none=True)
            logits=model(**tokens).logits
            conflict_loss=torch.nn.functional.binary_cross_entropy_with_logits(logits[:,0],target[:,0])
            supervised=target[:,1:].any(dim=1)
            topic_losses=torch.nn.functional.binary_cross_entropy_with_logits(logits[:,1:],target[:,1:],
                          reduction="none",pos_weight=logits.new_full((len(TOPICS),),2.5))
            topic_loss=(topic_losses.mean(dim=1)*supervised).sum()/supervised.sum().clamp(min=1)
            loss=conflict_loss+topic_loss
            loss.backward()
            torch.nn.utils.clip_grad_norm_(model.parameters(),1.)
            optimizer.step()
            losses.append(loss.item())
        f1,opening,extra=validation(model,valid)
        print(f"epoch={epoch+1} loss={sum(losses)/len(losses):.4f} validation_f1={f1:.4f} open={opening} extra={extra}",flush=True)
        if f1>best:
            best=f1
            out=args.root/"factorized"
            model.save_pretrained(out)
            tok.save_pretrained(out)
            (out/"meeting.json").write_text(json.dumps({"topics":TOPICS,"open_threshold":opening,
                                            "extra_topic_threshold":extra},ensure_ascii=False),encoding="utf-8")
