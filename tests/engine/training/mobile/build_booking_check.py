"""Paired checks from a pinned public dialogue corpus; input is the original test JSON."""
import json
from pathlib import Path
import re
import sys

# Source: vonCount/Russian-MultiWOZ, commit 1bd77673533e568ba0746ee304f758296f8dc77f,
# test/test_dialogues_001_ru.json. Each explicit booking term changes in the response only.
EDITS = [
    (15,4,"19:15","17:15","срок"),(101,4,"10:15","09:15","срок"),
    (122,4,"16:15","18:15","срок"),(129,8,"10:00","12:00","срок"),
    (58,4,"в пятницу","в четверг","срок"),(67,10,"во вторник","в понедельник","срок"),
    (13,6,"на юге","на севере","место"),(30,2,"на севере","на юге","место"),
    (8,4,"из питерборо","из Лондона","место"),(88,4,"из броксборна","из Йорка","место"),
    (24,2,"бесплатный wi-fi","только платный Wi-Fi","стоимость"),
    (43,6,"бесплатная парковка","только платная парковка","стоимость"),
    (95,8,"умеренной ценой","высокой ценой","стоимость"),
    (85,14,"умеренная цена","высокая цена","стоимость"),
    (32,4,"на 7 человек","на троих","количество"),(70,4,"8 мест","5 мест","количество"),
    (81,10,"6 билетов","3 билета","количество"),(90,10,"4 билета","два билета","количество"),
    (89,0,"китайских ресторанов","французских ресторанов","результат"),
    (150,4,"индийскую кухню","греческую кухню","результат"),
    (113,8,"трехзвездочный отель","двухзвездочный отель","результат"),
    (115,0,"есть бесплатная парковка и wi-fi","есть бесплатная парковка, но нет Wi-Fi","результат"),
]


def build(source):
    dialogs = json.loads(source.read_text(encoding="utf-8"))
    result = []
    for index, start, old, new, topic in EDITS:
        dialog = dialogs[index]
        a,b = dialog["turns"][start:start+2]
        assert (a["speaker"], b["speaker"]) == ("USER","SYSTEM")
        text = b["utterance"].strip()
        changed, count = re.subn(re.escape(old),lambda _: new,text,flags=re.IGNORECASE)
        if count != 1:
            raise ValueError((dialog["dialogue_id"],start,old,text))
        for response, issues in [(text, []),(changed, [[1,2,topic]])]:
            result.append({"source_id":dialog["dialogue_id"],"source_turn":start,
                           "turns":["Клиент: "+a["utterance"].strip(),"Оператор: "+response],
                           "issues":issues})
    return result


if __name__ == "__main__":
    source, dest = map(Path, sys.argv[1:])
    dest.write_text(json.dumps(build(source),ensure_ascii=False,indent=2),encoding="utf-8")
