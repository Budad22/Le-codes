"""Score each pair of different speakers in the context of the complete conversation."""
from itertools import combinations

LABELS = ("нет", "срок", "результат", "количество", "стоимость", "ответственный", "место", "способ")
SYSTEM = (
    "Сопоставь две отмеченные звёздочками реплики разных людей. "
    "Остальные реплики дают контекст. Есть ли к концу беседы несовместимые "
    "ожидания по одному предмету между отмеченными репликами? "
    "Ответь одним словом: " + ", ".join(LABELS) + "."
)


def candidates(turns):
    speakers = [turn.split(":", 1)[0].strip() for turn in turns]
    if any(":" not in turn or not speaker for turn, speaker in zip(turns, speakers)):
        raise ValueError("Каждой реплике нужна метка участника перед двоеточием")
    for i, j in combinations(range(len(turns)), 2):
        if speakers[i] != speakers[j]:
            yield i + 1, j + 1


def messages(turns, pair):
    lines = [("* " if n in pair else "  ") + turn for n, turn in enumerate(turns, 1)]
    return [{"role": "system", "content": SYSTEM}, {"role": "user", "content": "\n".join(lines)}]
