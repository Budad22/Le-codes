"""Add paired booking confirmations from RussianMultiWOZ TRAIN files to selector training."""
import json
import random
import re
import sys
from pathlib import Path

from build_context_selector import chat, main as build_context

# Replacements deliberately use Russian forms suitable on either side of a booking exchange.
REPLACEMENTS = {
    "срок": [("понедельник", "четверг"), ("в пятницу", "во вторник"),
             ("в субботу", "в воскресенье"), ("в воскресенье", "в субботу"),
             ("в среду", "в пятницу"), ("в четверг", "в понедельник")],
    "место": [("на юге","на севере"),("на севере","на юге"),("на западе","на востоке"),
              ("на востоке","на западе"),("в центре","на окраине"),
              ("из кембриджа","из Йорка"),("из питерборо","из Лондона")],
    "стоимость": [("бесплатная парковка","только платная парковка"),
                  ("бесплатный wi-fi","платный Wi-Fi"),("умеренной ценой","высокой ценой"),
                  ("дешевый ресторан","дорогой ресторан"),("умеренном ценовом диапазоне","дорогом ценовом диапазоне")],
    "результат": [("китайскую кухню","французскую кухню"),("индийскую кухню","греческую кухню"),
                  ("итальянский ресторан","испанский ресторан"),("гостевой дом","крупный отель")],
}
REJECT = re.compile(r'к сожалению|извините|не удалось|не могу|ничего|нет подходящ|не найден|не наш[её]л', re.I)
CONFIRM = re.compile(r'заброниров|зарезервир|успешн|находится|расположен|отправляется|прибывает|есть |предлагает|подают|имеет ', re.I)


def changed_values(user, agent):
    words = user.lower().replace("ё","е")
    original = agent.lower().replace("ё","е")
    shared_times = set(re.findall(r'\b(?:[01]?\d|2[0-3]):[0-5]\d\b', words))
    for clock in sorted(shared_times):
        if original.count(clock) != 1 or len(shared_times) != 1:
            continue
        hour, minute = map(int,clock.split(":"))
        # Do not invert an earliest or latest permissible arrival into another valid time.
        if re.search(r'до |после |не позднее|раньше|позже|к \d',words):
            continue
        replacement = f"{(hour+3)%24:02}:{minute:02}"
        yield "срок", re.sub(re.escape(clock), replacement, agent, count=1)
    for match in re.finditer(r'\b([2-8]) (?:человек|человека|билет\w*|мест\w*|ноч\w*)', original):
        amount = match.group(1)
        if re.search(r'\b'+amount+r' (?:человек|билет|мест|ноч)',words):
            start, end = match.span(1)
            # Replace the entire noun phrase to preserve numeral agreement.
            item = match[0].split(" ",1)[1]
            if item.startswith("человек"): phrase="9 человек"
            elif item.startswith("билет"): phrase="9 билетов"
            elif item.startswith("ноч"): phrase="9 ночей"
            else: phrase="9 мест"
            yield "количество",agent[:start]+phrase+agent[match.end():]
    for topic, alternatives in REPLACEMENTS.items():
        for old,new in alternatives:
            if old not in words or original.count(old)!=1: continue
            start = original.index(old)
            yield topic, agent[:start]+new+agent[start+len(old):]


def main(output, paths):
    build_context(output)
    rng = random.Random(73019)
    pool = {"train":{}, "validation":{}}
    seen = set()
    for path in paths:
        for d in json.loads(path.read_text(encoding="utf-8")):
            split = "validation" if rng.randrange(9)==0 else "train"
            turns = d["turns"]
            for a,b in zip(turns,turns[1:]):
                if (a["speaker"],b["speaker"]) != ("USER","SYSTEM"): continue
                user,agent = a["utterance"].strip(), b["utterance"].strip()
                if len(user)+len(agent)>460 or REJECT.search(agent) or not CONFIRM.search(agent):continue
                if (user,agent) in seen:continue
                seen.add((user,agent))
                for topic,changed in changed_values(user,agent):
                    if changed!=agent:pool[split].setdefault(topic,[]).append((user,agent,changed))
    for split,topics in pool.items():
        p = output/f"selector-{split}.jsonl"
        rows = [json.loads(line) for line in p.read_text(encoding="utf-8").splitlines()]
        rng.shuffle(rows)
        if split=="train":rows = rows[:700]
        for topic, cases in topics.items():
            rng.shuffle(cases)
            selected = cases[:65 if split=="train" else 10]
            for user,original,changed in selected:
                a,b=rng.choice([("Клиент","Оператор"),("А","Б"),("Гость","Администратор")])
                rows.append(chat([(a,user),(b,original)],[]))
                rows.append(chat([(a,user),(b,changed)],[[1,2,topic]]))
            print(split,topic,len(selected))
        rng.shuffle(rows)
        p.write_text("".join(json.dumps(row,ensure_ascii=False)+"\n" for row in rows),encoding="utf-8")


if __name__=="__main__":
    dest,*sources=map(Path,sys.argv[1:])
    main(dest,sources)
