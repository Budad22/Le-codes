"""Teach the model to consider each indicated pair in the context of the complete conversation."""
import json
import sys
from itertools import combinations
from pathlib import Path

from build_selector import main as build_examples

SYSTEM = ("Сравни перечисленные пары реплик двух людей с учётом ВСЕГО диалога. "
          "Для каждой пары по порядку верни список тем оставшихся расхождений. "
          "срок — время или длительность, количество — число, стоимость — оплата или цена, "
          "ответственный — кто выполняет, место — где, способ — как выполняют, "
          "результат — свойства, состав или готовность. Если два условия несовместимы, укажи оба. "
          "Совместимые условия, разные объекты, уточнение без второй позиции и принятые поправки "
          'дают пустой список. Формат {"topics":[[],["место"]]}.')


def requests(turns):
    speakers = [t.partition(":")[0] for t in turns]
    pairs = [(i+1,j+1) for i,j in combinations(range(len(turns)),2) if speakers[i]!=speakers[j]]
    numbered = "\n".join(f"{i}. {t}" for i,t in enumerate(turns,1))
    for start in range(0,len(pairs),6):
        group = pairs[start:start+6]
        text = numbered+"\nПары: "+", ".join(f"{i}–{j}" for i,j in group)
        yield group,[{"role":"system","content":SYSTEM},{"role":"user","content":text}]


def main(out):
    build_examples(out, True)
    for split in ["train","validation"]:
        path = out / f"selector-{split}.jsonl"
        converted = []
        for line in path.read_text(encoding="utf-8").splitlines():
            row = json.loads(line)
            turns = [t.partition(". ")[2] for t in row["messages"][1]["content"].splitlines()]
            issues = json.loads(row["answer"])["issues"]
            for pairs,messages in requests(turns):
                labels = [[label for a,b,label in issues if (a,b)==pair] for pair in pairs]
                converted.append({"messages":messages,"answer":json.dumps({"topics":labels},ensure_ascii=False,separators=(",",":"))})
        path.write_text("".join(json.dumps(x,ensure_ascii=False)+"\n" for x in converted),encoding="utf-8")


if __name__=="__main__":
    main(Path(sys.argv[1]))
