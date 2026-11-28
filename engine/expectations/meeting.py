"""Analyze a two-person meeting with a llama.cpp server running on this device."""
import argparse
import json
from pathlib import Path
from urllib.request import Request, urlopen

from engine.expectations.refine import refine

DIRECTORY = Path(__file__).resolve().parent
CONFIG = json.loads((DIRECTORY / "instructions.json").read_text(encoding="utf-8"))


def complete(port, system, text, limit, grammar=None, *, grammar_text=None):
    payload = {
        "messages": [{"role": "system", "content": system}, {"role": "user", "content": text}],
        "temperature": 0,
        "max_tokens": limit,
    }
    if grammar_text is not None:
        payload["grammar"] = grammar_text
    elif grammar:
        payload["grammar"] = (DIRECTORY / grammar).read_text(encoding="utf-8")
    request = Request(
        f"http://127.0.0.1:{port}/v1/chat/completions",
        data=json.dumps(payload).encode(),
        headers={"Content-Type": "application/json"},
    )
    with urlopen(request, timeout=300) as response:
        choice = json.load(response)["choices"][0]
    if "grammar" in payload and choice["finish_reason"] != "stop":
        raise ValueError("Генерация оборвалась до конца ответа")
    return choice["message"]["content"]


def verify(port, transcript, cards):
    confirmed = []
    for start in range(0, len(cards), 5):
        confirmed.extend(_verify_group(port, transcript, cards[start:start + 5]))
    return confirmed


def _verify_group(port, transcript, cards):
    descriptions = [
        f"{i}. Реплики {card['evidence']}: {card['explanation']}"
        for i, card in enumerate(cards, 1)
    ]
    text = transcript + "\nКарточки для проверки:\n" + "\n".join(descriptions) + "\n"
    answer = complete(port, CONFIG["verify"], text, 950, "verification.gbnf")
    checks = json.loads(answer)["checks"]
    if sorted(check["id"] for check in checks) != list(range(1, len(cards) + 1)):
        raise ValueError("Некорректные идентификаторы при проверке карточек")
    return [cards[check["id"] - 1] for check in checks if check["keep"]]


def analyze(turns, port, *, proposals_only=False):
    speakers = []
    for turn in turns:
        speaker, separator, text = turn.partition(":")
        if not separator or not speaker.strip() or not text.strip():
            raise ValueError("Каждая строка должна содержать участника и текст реплики")
        speakers.append(speaker.strip())
    if len(set(speakers)) > 2:
        raise ValueError("Ожидалась беседа двух участников")
    if len(set(speakers)) < 2:
        return []
    numbered = "\n".join(f"{i}. {t}" for i, t in enumerate(turns, 1))
    output = complete(port, CONFIG["ledger"], numbered, 1100, "comparison.gbnf")
    cards = json.loads(output)["issues"]
    if not isinstance(cards, list):
        raise ValueError("Ожидался список расхождений")
    grounded = []
    seen = set()
    for card in cards:
        evidence = card["evidence"]
        if not isinstance(evidence, list) or not all(type(n) is int for n in evidence):
            raise ValueError("Неверный формат ссылок на реплики")
        pair = sorted(evidence)
        if len(pair) != 2 or not 1 <= pair[0] < pair[1] <= len(turns):
            continue
        if speakers[pair[0] - 1] == speakers[pair[1] - 1]:
            continue
        if card["issue"] not in CONFIG["topics"] or not all(
            isinstance(card[k], str) and card[k].strip() for k in ("explanation", "question")
        ):
            raise ValueError("Некорректное содержание карточки")
        card = refine(card)
        key = (*pair, card["issue"])
        if key not in seen:
            grounded.append({**card, "evidence": pair, "positions": [turns[n-1] for n in pair]})
            seen.add(key)
    if cards and not grounded:
        raise ValueError("Модель не указала ни одной допустимой пары реплик")
    return grounded if proposals_only else verify(port, numbered, grounded)


if __name__ == "__main__":
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("transcript", type=Path)
    parser.add_argument("--port", type=int, default=8080)
    args = parser.parse_args()
    turns = [s.strip() for s in args.transcript.read_text().splitlines() if s.strip()]
    print(json.dumps(analyze(turns, args.port), ensure_ascii=False, indent=2))
