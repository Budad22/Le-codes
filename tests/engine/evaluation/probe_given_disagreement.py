"""Probe a running Qwen backend using known evidence pairs and hidden outcomes."""
import argparse
import json
from pathlib import Path
import time
from urllib.request import Request, urlopen


EXPLAIN = """Тебе уже известны номера двух реплик, где два человека расходятся. Объясни суть этого расхождения по тексту разговора.
В первой позиции опиши, что предлагает, утверждает или предполагает автор первой указанной реплики. Во второй опиши позицию автора второй указанной реплики.
Укажи конкретный предмет спора. Сохрани числа, отрицания и оговорки. Не додумывай деталей. Короткая реплика может зависеть от соседних реплик.
Верни один JSON-объект с тремя строковыми полями: left, right, issue."""

CLOSURE = """Тебе известны номера двух противоположных реплик. Просмотри последующие реплики и найди ту, в которой собеседники согласовали вариант именно по этому вопросу.
Выбери номер реплики, в которой один принимает конкретный вариант другого. Если варианты уточняют повтором и потом подтверждают этот повтор, выбери подтверждение. Если собеседник явно продолжает рассказ исходя из принятого варианта или повторяет его как свой, это тоже может закрыть спор.
Согласие по соседнему вопросу, объяснение причин, обычное «угу» без принятия позиции и уход к другой теме спор не закрывают. Если согласования не было, верни null.
Верни один JSON-объект с полями agreementId (целое число или null) и reason (одно короткое предложение по-русски)."""

VERIFY_CLOSURE = """Проверь конкретную позднюю реплику как завершение исходного спора двух людей.
Верни 1, только если автор этой реплики принимает конкретный вариант по тому же спорному обстоятельству. Допустимо явное подтверждение повторённого предложения или продолжение рассказа по новой версии.
Простое уточнение вопросом, повтор собственной позиции, объяснение причины, согласие по соседней детали и переход к другой теме дают 0. Верни только цифру."""


def transcript(case):
    labels = {}
    lines = []
    for turn in case["turns"]:
        speaker = labels.setdefault(turn["speakerId"], f"Участник {len(labels) + 1}")
        lines.append(f'{turn["id"]}. {speaker}: {turn["text"]}')
    left, right = case["pair"]
    if left == right or not {left, right} <= {turn["id"] for turn in case["turns"]}:
        raise ValueError("Unknown or identical evidence turns")
    return "\n".join(lines) + f"\n\nУказанные реплики: {left} и {right}."


def complete(endpoint, context, instruction, limit, grammar=None):
    payload = {
        "messages": [{"role": "system", "content": instruction}, {"role": "user", "content": context}],
        "max_tokens": limit, "temperature": 0,
    }
    if grammar:
        payload["grammar"] = grammar
    request = Request(
        endpoint, data=json.dumps(payload, ensure_ascii=False).encode("utf8"),
        headers={"Content-Type": "application/json"},
    )
    with urlopen(request, timeout=150) as response:
        return json.load(response)["choices"][0]


def probe(endpoint, context, instruction, limit, fields):
    started = time.monotonic()
    choice = complete(endpoint, context, instruction, limit)
    raw = choice["message"]["content"]
    try:
        parsed = json.loads(raw)
        if choice["finish_reason"] != "stop" or not isinstance(parsed, dict) or not fields.keys() <= parsed.keys():
            raise ValueError("Incomplete output")
        if any(type(parsed[key]) not in allowed for key, allowed in fields.items()):
            raise ValueError("Unexpected field type")
        return {"output": parsed, "seconds": round(time.monotonic() - started, 2)}
    except (TypeError, ValueError):
        return {"error": "invalid output", "raw": raw, "finish": choice["finish_reason"]}


def scan_later_turns(endpoint, case):
    checked = []
    for end, turn in enumerate(case["turns"]):
        if turn["id"] <= max(case["pair"]):
            continue
        context = transcript({**case, "turns": case["turns"][:end + 1]})
        context += f'\nВозможное согласование: {turn["id"]}.'
        choice = complete(endpoint, context, VERIFY_CLOSURE, 4, 'root ::= "0" | "1"')
        label = choice["message"]["content"].strip()
        if choice["finish_reason"] != "stop" or label not in ("0", "1"):
            raise ValueError("Expected a binary closure decision")
        checked.append({"agreementId": turn["id"], "accepts": label == "1"})
    accepted = [turn["agreementId"] for turn in checked if turn["accepts"]]
    return {"agreementId": accepted[-1] if accepted else None, "checked": checked}


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("cases", type=Path, help="JSON array of cases containing only key, turns and pair")
    parser.add_argument("output", type=Path, help="JSON lines of ungraded predictions")
    parser.add_argument("--endpoint", default="http://127.0.0.1:18080/v1/chat/completions")
    parser.add_argument("--verify-later", action="store_true",
                        help="Score each candidate after the pair using a binary prompt")
    args = parser.parse_args()
    cases = json.loads(args.cases.read_text(encoding="utf8"))
    done = set()
    if args.output.exists():
        done = {json.loads(line)["key"] for line in args.output.read_text(encoding="utf8").splitlines()}
    with args.output.open("a", encoding="utf8") as out:
        for case in cases:
            if case["key"] in done:
                continue
            context = transcript(case)
            row = {"key": case["key"], "pair": case["pair"]}
            if args.verify_later:
                row["closure"] = {"output": scan_later_turns(args.endpoint, case)}
            else:
                row["explanation"] = probe(args.endpoint, context, EXPLAIN, 240,
                                           {"left": (str,), "right": (str,), "issue": (str,)})
                row["closure"] = probe(args.endpoint, context, CLOSURE, 128,
                                       {"agreementId": (int, type(None)), "reason": (str,)})
            print(json.dumps(row, ensure_ascii=False), file=out, flush=True)
            print(case["key"], "complete", flush=True)


if __name__ == "__main__":
    main()
