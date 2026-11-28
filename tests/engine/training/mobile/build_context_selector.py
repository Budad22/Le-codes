"""Train the selector on multi-condition statements, intervening topics and partial agreements."""
import json
import random
import sys
from pathlib import Path

from build_selector import ROOT, ROWS, SYSTEM, examples


def chat(turns, issues):
    text = "\n".join(f"{i}. {speaker}: {words}" for i, (speaker, words) in enumerate(turns, 1))
    return {"messages": [{"role": "system", "content": SYSTEM}, {"role": "user", "content": text}],
            "answer": json.dumps({"issues": issues}, ensure_ascii=False, separators=(",", ":"))}


def mixed(rows, rng):
    people = [("Саша","Маша"),("Л","И"),("А","Б"),("Павел","Нина"),("Участник 1","Участник 2")]
    for i,(topic, first, second, yes) in enumerate(rows):
        rest = rows[i+1:] + rows[:i]
        other, x, y, also_yes = next(row for row in rest if row[0] != topic)
        a,b = rng.choice(people)
        lead = [(b,"У тебя сейчас есть пара минут?"),(a,"Да, говори."), (b,"Пока не забыл, хочу обсудить всё сразу.")]
        before = lead[:rng.randrange(len(lead)+1)]
        n = len(before)
        for turns, issues in [
            ([(a,first+" "+x),(b,second+" "+y)], [[n+1,n+2,topic],[n+1,n+2,other]]),
            ([(a,first+" "+x),(b,yes+" "+y)], [[n+1,n+2,other]]),
            ([(a,first+" "+x),(b,second+" "+also_yes)], [[n+1,n+2,topic]]),
            ([(a,first+" "+x),(b,yes+" "+also_yes)], []),
            ([(a,first),(b,"Давай сначала вот что. "+x),(a,also_yes),(b,second)], [[n+1,n+4,topic]]),
            ([(a,first),(b,second),(a,"С этим разобрались, принимаю твоё предложение."),
              (b,x),(a,y)], [[n+4,n+5,other]]),
            ([(a,first),(b,second),(a,"Я тебя услышала. Перейдём к следующему вопросу."),
              (b,x),(a,also_yes)], [[n+1,n+2,topic]]),
        ]:
            yield chat(before+turns, issues)


def main(out):
    rng = random.Random(19471)
    rows = [s.split("|") for s in ROWS+(ROOT/"natural-contrasts.txt").read_text().splitlines()]
    rng.shuffle(rows)
    natural = [json.loads(line) for line in (ROOT/"selector-conversations.jsonl").read_text().splitlines()]
    rng.shuffle(natural)
    for split, stems, dialogs in [("train",rows[12:],natural[8:]), ("validation",rows[:12],natural[:8])]:
        base = list(examples(stems,144))
        rng.shuffle(base)
        data = base[:len(base)//2] + list(mixed(stems,rng))
        for case in dialogs:
            turns = [t.split(": ",1) for t in case["turns"]]
            data.append(chat(turns,case["issues"]))
            a,b = dict.fromkeys(t[0] for t in turns)
            offset = [(b,"Можно я запишу, чтобы мы ничего не потеряли?"),(a,"Конечно.")]
            data.append(chat(offset+turns,[[i+2,j+2,label] for i,j,label in case["issues"]]))
        rng.shuffle(data)
        (out/f"selector-{split}.jsonl").write_text("".join(json.dumps(d,ensure_ascii=False)+"\n" for d in data),encoding="utf-8")


if __name__=="__main__":
    main(Path(sys.argv[1]))
