"""Build examples for separate conflict and topic heads; keep topic supervision on agreements."""
import json
import random
import sys
from itertools import combinations
from pathlib import Path

from data import AGREE, ASIDE, FRAMES, OBJECTS, OPEN, ROWS, pair_input

SOURCE = Path(__file__).with_name("natural-contrasts.txt")
VALUES = ("среду", "пятницу", "субботу", "воскресенье")
NAMES = ("Артур", "Клим", "Диана", "Глеб", "Лилия", "Марина")


def build(manual, objects, seed):
    rng = random.Random(seed)
    cases = {}

    def add(turns, positive, typed):
        for i,j in combinations(range(len(turns)),2):
            if turns[i].partition(":")[0] == turns[j].partition(":")[0]:
                continue
            key = pair_input(turns,i,j)
            # Empty labels mean that this pair has no common annotated axis.
            cases[key] = [int((i,j) in positive), typed.get((i,j),[])]

    def series(topic, a, different, same, unrelated):
        s,t = rng.sample(["А: ","Б: "],2)
        def example(body, positive=False, axis=True):
            context = [t+rng.choice(ASIDE)] if rng.random() < .4 else []
            gap = [s+rng.choice(ASIDE)] if rng.random() < .25 else []
            i = len(context)
            j = i+len(gap)+1
            turns = context+[s+a]+gap+[t+body[0]]+body[1:]
            add(turns, {(i,j)} if positive else set(), {(i,j):[topic]} if axis else {})
        example([different],True)
        example([different,s+rng.choice(OPEN)],True)
        example([different,s+rng.choice(ASIDE)],True)
        example([same])
        example([different,s+rng.choice(AGREE)])
        example([different,s+"Хорошо. "+same,t+"Нет, я согласен с твоим первоначальным предложением." ] )
        example([unrelated],axis=False)
        example(["Пока не выяснили, вернусь с ответом."],axis=False)

    for row in manual:
        topic,a,b,c = row.split("|")
        unrelated = rng.choice([x.split("|")[1] for x in manual if x.split("|")[0]!=topic])
        series(topic,a,b,c,unrelated)
    for o in objects:
        for topic,frames in FRAMES.items():
            for a,b,c in frames:
                x,y=rng.sample(VALUES,2)
                p,q=rng.sample(NAMES,2)
                n,m=rng.sample([3,5,8,10,12,15,20,25,30,60,100],2)
                v,w=rng.sample(["вокзала","метро","входа","сцены","павильона"],2)
                vals=dict(o=o,x=x,y=y,p=p,q=q,n=n,m=m,a=v,b=w)
                # Two explicit objects with incompatible values are hard negatives when they refer to different orders.
                other=rng.choice([k for k in objects if k!=o])
                unrelated = f"Для другого заказа ({other}) у нас свой план. "+b.format(**{**vals,"o":other})
                series(topic,*[s.format(**vals) for s in (a,b,c)],unrelated)
        for _ in range(8):
            s,t=rng.sample(["А: ","Б: "],2)
            x,y=rng.sample(VALUES,2)
            n,m=rng.sample([4,8,14,20,100,600],2)
            aa=f"{o.capitalize()} нужен в {x}, тираж {n} штук."
            bb=f"Выпустим {o} только в {y}, всего {m} штук."
            a=s+aa;b=t+bb
            both={(0,1):["срок","количество"]}
            add([a,b],set(both),both)
            add([a,b,s+f"По дню ладно, в {y} тоже годится, но количество всё ещё обсуждаем."],{(0,1)},{(0,1):["количество"]})
            add([a,b,s+"Согласна и с тиражом, и с новым днём."],set(),both)
            add([a,t+f"В {x} привезём {n} экземпляров, как просили."],set(),both)
            ignored=rng.choice([k for k in objects if k!=o])
            add([s+f"{o.capitalize()} планируем в {x}.",t+f"А {ignored} заберут в {y}."],set(),{(0,1):["срок"]})
            day = rng.randrange(1, 27)
            add([s+f"Предельный срок — {day+2} число.",t+f"Сдадим раньше, {day} числа."],set(),{(0,1):["срок"]})
    rows = [[*k,*v] for k,v in cases.items()]
    yes=[v for v in rows if v[2]]
    hard=[v for v in rows if not v[2] and v[3]]
    easy=[v for v in rows if not v[2] and not v[3]]
    rng.shuffle(hard);rng.shuffle(easy)
    result=yes+hard[:len(yes)]+easy[:len(yes)]
    rng.shuffle(result)
    return result



if __name__=="__main__":
    output=Path(sys.argv[1]);output.mkdir(parents=True,exist_ok=True)
    natural=SOURCE.read_text(encoding="utf-8").splitlines()
    # Hold out whole natural phrasings as well as object names for validation.
    train=build(ROWS+[x for i,x in enumerate(natural) if i%5!=0],OBJECTS[:-6],34)
    valid=build([x for i,x in enumerate(natural) if i%5==0],OBJECTS[-6:],61)
    train_keys={(row[0],row[1]) for row in train}
    valid=[row for row in valid if (row[0],row[1]) not in train_keys]
    for name,rows in [("train",train),("valid",valid)]:
        (output/(name+".json")).write_text(json.dumps(rows,ensure_ascii=False),encoding="utf-8")
        print(name,len(rows))
