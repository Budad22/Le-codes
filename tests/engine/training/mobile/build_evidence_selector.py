"""Create a sentence-level evidence selection task from independently split labeled pairs."""
import argparse
import json
import random
import re
from pathlib import Path

from build_spoken_pair import TOPICS

PROMPT = (
    "Сопоставь высказывания А и Б. Найди фразы с разными позициями об одном предмете. "
    "Вопрос без своей версии, два разных предмета или согласие не образуют расхождения. "
    "Верни номер фразы А, номер фразы Б и номер темы через запятую. Если расхождения нет, верни 0. "
    + "Темы: " + ", ".join(f"{i} {t}" for i, t in enumerate(TOPICS, 1)) + "."
)
# These lines carry no position on the subject of a disagreement. The validation
# fillers are distinct, so recognition of a repeated sentence cannot solve the test.
FILLERS = {
    "train": (
        "Я ещё чай себе налью.", "Да, я тебя слышу.", "Извини, у меня дверь хлопнула.",
        "А ты продолжай, я слушаю.", "Что-то на улице шумят.", "Погоди, окно прикрою.",
        "Давай, рассказывай.", "Эту историю я помню.", "Так, на чём мы остановились?",
        "Дай мне договорить мысль.", "Пока ты говорил, я делал пометки.", "У меня тут ручка укатилась.",
        "Мне пересказывали это в дороге.", "А что было дальше?", "Мы про это ещё поговорим.",
        "Голос у меня сегодня немного сел.", "Подвинь, пожалуйста, микрофон.", "Ты меня слышишь?",
        "Так, секунду, я запишу.", "Я сейчас вспомню, как там было.",
    ),
    "validation": (
        "Сейчас я поставлю кружку.", "Повтори последнюю фразу.", "Я тебя внимательно слушаю.",
        "Из коридора доносится музыка.", "Постой, мысль потерял.", "Секундочку, возьму блокнот.",
        "Так о чём это мы?", "Можно я закончу?", "Меня тут ненадолго отвлекли.",
    ),
}

# Unrelated, mutually compatible asides with salient quantities and negations.
# Reject an aside when the original pair also discusses its subject.
ASIDES = {
    "train": [
        ("круж|чай|чаш", "Мне чай без сахара.", "А я себе две ложки положил."),
        ("телефон|заряд|батар", "У меня телефон почти разрядился.", "Зарядка для телефона лежит рядом."),
        ("ручк|блокнот|писа", "Тут в блокноте ещё три пустые страницы.", "Мне хватит одной страницы для заметок."),
        ("свет|ламп|окн", "Вчера лампа совсем не горела.", "Сегодня я лампу уже поменял."),
        ("сосед|ремонт|дрел", "Сосед вчера шумел с утра.", "А сегодня у соседей тихо."),
        ("автобус|метро|доех", "Я сюда добрался на автобусе.", "Я пришла пешком, мне тут недалеко."),
        ("запис|микрофон|слыш", "Я включил запись пять минут назад.", "Да, вижу, диктофон пишет."),
        ("час|времен|встреч", "У меня на разговор ещё минут двадцать.", "Мне хватит и десяти минут."),
    ],
    "validation": [
        ("кофе|молок|стакан", "Себе я взял кофе с молоком.", "А я без молока пью."),
        ("книж|книг|том", "Первый том я читал в поезде.", "Второй том я ещё даже не открывал."),
        ("письм|почт|адрес", "Мне уже пришло письмо.", "В свой ящик я пока не заглядывала."),
    ],
}


def sentences(text):
    return [v.strip() for v in re.split(r"(?<=[.!?…])\s+", text.strip()) if v.strip()]


def question(first, second):
    return "\n".join(f"{speaker}{i}. {line}" for speaker, side in (("А", first), ("Б", second))
                     for i, line in enumerate(side, 1))


def build(source, output):
    output.mkdir(parents=True, exist_ok=True)
    for split, seed in (("train", 4738), ("validation", 7234)):
        rng = random.Random(seed)
        originals = json.loads((source / (split + ".json")).read_text(encoding="utf-8"))
        rows = {}
        for item in originals:
            a, b, topic = item["a"], item["b"], item["label"]
            # The inherited gold refers to whole turns. Only single-sentence originals
            # supply gold sentence boundaries, particularly for corrections and negations.
            if len(sentences(a)) != 1 or len(sentences(b)) != 1:
                continue
            variants = (8 if topic else 2) if split == "train" else 1
            for variant in range(variants):
                fillers = rng.sample(FILLERS[split], 4)
                asides = [pair for pattern, *pair in ASIDES[split] if not re.search(pattern, a + " " + b, re.I)]
                aside = rng.choice(asides) if asides and rng.random() < .6 else None
                sides = []
                indices = []
                for i, original in enumerate((a, b)):
                    count = 0 if variant == 0 and split == "train" else rng.randrange(3)
                    side = fillers[2*i:2*i + count]
                    if aside and (variant or split == "validation"):
                        side[:1] = [aside[i]]
                        count = len(side)
                    pos = rng.randrange(count + 1)
                    side.insert(pos, original)
                    sides.append(side)
                    indices.append(pos + 1)
                content = question(*sides)
                answer = f"{indices[0]},{indices[1]},{topic}" if topic else "0"
                if content in rows and rows[content] != answer:
                    raise ValueError("Ambiguous annotation")
                rows[content] = answer
        items = list(rows.items())
        rng.shuffle(items)
        with (output / f"selector-{split}.jsonl").open("w", encoding="utf-8") as out:
            for content, answer in items:
                messages = [dict(role="system", content=PROMPT), dict(role="user", content=content)]
                print(json.dumps(dict(messages=messages, answer=answer), ensure_ascii=False), file=out)
        print(split, len(items), sum(answer != "0" for _, answer in items))


if __name__ == "__main__":
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("source", type=Path)
    parser.add_argument("output", type=Path)
    args = parser.parse_args()
    build(args.source, args.output)
