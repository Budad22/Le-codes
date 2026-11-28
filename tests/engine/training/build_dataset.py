"""Generate synthetic LoRA data grouped by topic for MLX-LM."""
import argparse
import json
import random
from pathlib import Path

SYSTEM = (
    "Найди одно открытое расхождение ожиданий по одному предмету встречи. "
    "Учитывай договорённость в конце. Верни JSON с полями evidence (номера "
    "двух исходных реплик либо пустой массив) и question (конкретный вопрос "
    "для уточнения либо null)."
)

# Each row contains a topic, two alternative commitments, a different topic,
# a neutral aside, and a specific question for the positive example.
TOPICS = {
    "train": [
        ("поставка стульев", "поставка стульев нужна утром", "стулья привезём после обеда", "шкафы привезём утром", "Въезд со двора.", "Когда привезут стулья, утром или после обеда?"),
        ("ролик", "к показу нужен ролик с озвучкой", "к показу будет ролик без звука", "к показу будет готов афишный текст", "Показ пройдёт в малом зале.", "К показу готовим ролик с озвучкой или без звука?"),
        ("выгрузка заказов", "выгрузку заказов ждём за весь месяц", "выгрузим заказы только за последнюю неделю", "за месяц выгрузим остатки", "Отчёт получит бухгалтерия.", "Выгрузка заказов нужна за неделю или за весь месяц?"),
        ("пропуска", "пропуска нужны для 40 гостей", "выдадим пропуска только 25 гостям", "подготовим 40 бейджей", "Список хранит администратор.", "Сколько пропусков оформляем, 25 или 40?"),
        ("замена принтера", "принтер надо заменить до открытия", "принтер заменим после закрытия", "сканер заменим до открытия", "Мастер уже получил адрес.", "Когда меняем принтер, до открытия или после закрытия?"),
        ("перенос сайта", "при переносе сайта нужен архив всех страниц", "перенесём только действующие страницы", "базу контактов заберём целиком", "Домен остаётся прежним.", "При переносе берём все страницы сайта или только действующие?"),
        ("мебель для офиса", "мебель нужна с доставкой и сборкой", "мебель привезём без сборки", "соберём только уже купленные стойки", "Охрана знает о доставке.", "Кто собирает новую мебель после доставки?"),
        ("письмо поставщикам", "письмо отправляем всем поставщикам", "письмо отправим только новым поставщикам", "анкету отправим всем поставщикам", "Адреса есть у отдела закупок.", "Письмо отправляем всем поставщикам или только новым?"),
    ],
    "valid": [
        ("экскурсия", "на экскурсию нужны два гида", "на экскурсию дадим одного гида", "на трансфер выделим два автобуса", "Группа собирается у входа.", "Для экскурсии подтверждаем одного гида или двух?"),
        ("доставка образцов", "образцы нужны в лаборатории к девяти", "образцы будут в лаборатории к полудню", "расходники доставят к девяти", "Лаборатория на втором этаже.", "К какому часу доставляем образцы в лабораторию?"),
    ],
    "test": [
        ("упаковка", "на пробной партии нужна печать на каждой коробке", "печать будет только на транспортных коробах", "этикетки будут на каждой бутылке", "Партия уйдёт в один магазин.", "На каких коробках печатаем маркировку пробной партии?"),
        ("ремонт переговорной", "ремонт переговорной должен включать покраску стен", "в ремонте переговорной предусмотрена только замена пола", "в коридоре запланирована покраска стен", "Ключи лежат у администратора.", "В ремонт переговорной входит покраска стен или только замена пола?"),
        ("обучение операторов", "обучение операторов рассчитано на три дня", "на обучение операторов выделим один день", "тестирование системы займёт три дня", "Ссылку разошлёт администратор.", "Сколько дней выделяем на обучение операторов, один или три?"),
    ],
}


def examples(topic, expand=False):
    name, expected, offered, unrelated, aside, question = topic
    frames = [
        ([], f"А: По договорённости {expected}.", "Б: Со своей стороны {}.",
         f"А: Понял, тогда согласен, что {offered}.", f"Б: Да, подтверждаю, что {expected}."),
        ([f"Б: {aside}"], f"А: Для нас важно, чтобы выполнялось условие: {expected}.",
         "Б: В нашем плане так: {}.",
         f"А: Принимаю твой вариант: {offered}.", f"Б: Всё так, подтверждаю: {expected}."),
    ]
    if expand:
        frames.extend([
            ([], f"А: Правильно понимаю, что {expected}?", "Б: По текущему плану {}.",
             f"А: Хорошо, тогда запишу, что {offered}.", f"Б: Именно, {expected}."),
            ([f"А: {aside}"], f"А: Зафиксируем, пожалуйста: {expected}.", "Б: Уточню свою позицию: {}.",
             f"А: Договорились, запишу так: {offered}.", f"Б: Подтверждаю, {expected}."),
        ])
    for context, a, reply, agree, neutral in frames:
        b = reply.format(offered)
        pair = [len(context) + 1, len(context) + 2]
        for turns, evidence, clarification in (
            (context + [a, b], pair, question),
            (context + [a, b, agree], [], None),
            (context + [a, reply.format(unrelated)], [], None),
            (context + [a, neutral], [], None),
            (context + [f"А: Что в итоге решаем по теме «{name}»?", "Б: Уточню у команды."], [], None),
        ):
            user = "\n".join(f"{index}. {turn}" for index, turn in enumerate(turns, 1))
            answer = json.dumps({"evidence": evidence, "question": clarification}, ensure_ascii=False)
            yield {"messages": [
                {"role": "system", "content": SYSTEM},
                {"role": "user", "content": user},
                {"role": "assistant", "content": answer},
            ]}


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("directory", type=Path)
    parser.add_argument("--balanced", action="store_true", help="add train variants and balance both labels")
    args = parser.parse_args()
    args.directory.mkdir(parents=True, exist_ok=True)
    randomizer = random.Random(17)
    for split, topics in TOPICS.items():
        rows = [row for topic in topics for row in examples(topic)]
        # Balance positives with different kinds of negatives without duplicating any dialogue.
        positive = [row for row in rows if json.loads(row["messages"][-1]["content"])["evidence"]]
        negative = [row for row in rows if not json.loads(row["messages"][-1]["content"])["evidence"]]
        randomizer.shuffle(negative)
        if split == "train":
            chosen = positive + negative[:2 * len(positive)]
        else:
            chosen = positive + negative
        randomizer.shuffle(chosen)
        if split == "train" and args.balanced:
            expanded = [row for topic in topics for row in examples(topic, expand=True)]
            positive = [row for row in expanded if json.loads(row["messages"][-1]["content"])["evidence"]]
            negative = [row for row in expanded if not json.loads(row["messages"][-1]["content"])["evidence"]]
            train_randomizer = random.Random(17)
            train_randomizer.shuffle(negative)
            chosen = positive + negative[:len(positive)]
            train_randomizer.shuffle(chosen)
        with (args.directory / f"{split}.jsonl").open("w", encoding="utf-8") as file:
            for row in chosen:
                file.write(json.dumps(row, ensure_ascii=False) + "\n")
        print(f"{split}: {len(chosen)} dialogues, {len(positive)} positive")


if __name__ == "__main__":
    main()
