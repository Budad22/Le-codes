"""Compare JSON question suggestions with and without a supplied evidence pair."""
import argparse
import json
from pathlib import Path
import re
import time
from urllib.request import Request, urlopen

SYSTEM = """Ты помогаешь двум собеседникам после разговора. Предлагай вопрос, если два человека выражают несовместимые версии или ожидания об одном конкретном обстоятельстве.
Короткий ответ может возражать против предыдущей реплики. Обычный вопрос, дополнение, поправка самого себя и согласие не считаются расхождением. Укажи обе позиции без догадок о том, чего нет в репликах. Даже если участники позже договорились, исходный спор можно указать.
Для каждой найденной пары дай один нейтральный вопрос, ответ на который уточнит именно это расхождение. Используй исходные номера двух реплик разных людей.
Верни только один JSON-объект по форме {"items":[{"ids":[1,2],"left":"первая позиция","right":"вторая позиция","question":"короткий вопрос?"}]}. Если подходящей пары нет, верни {"items":[]}."""


def input_text(case, supplied):
    labels = {}
    lines = []
    for turn in case["turns"]:
        who = labels.setdefault(turn["speakerId"], f"Участник {len(labels) + 1}")
        lines.append(f'{turn["id"]}. {who}: {turn["text"]}')
    if supplied:
        a, b = case["pair"]
        lines += ["", f"Правильная пара уже указана: {a} и {b}. Объясни позиции именно этих двух реплик и задай один вопрос."]
    return "\n".join(lines)


def query(endpoint, case, supplied):
    payload = {
        "messages": [{"role": "system", "content": SYSTEM},
                     {"role": "user", "content": input_text(case, supplied)}],
        "max_tokens": 256 if supplied else 420,
        "temperature": 0,
        "chat_template_kwargs": {"enable_thinking": False},
    }
    request = Request(endpoint, data=json.dumps(payload, ensure_ascii=False).encode("utf8"),
                      headers={"Content-Type": "application/json"})
    started = time.monotonic()
    with urlopen(request, timeout=240) as response:
        choice = json.load(response)["choices"][0]
    raw = choice["message"].get("content") or ""
    result = {"seconds": round(time.monotonic() - started, 2)}
    clean = re.sub(r"^\s*\x60{3}(?:json)?\s*|\s*\x60{3}\s*$", "", raw, flags=re.I)
    try:
        content = json.loads(clean)
        if choice["finish_reason"] != "stop" or not isinstance(content["items"], list):
            raise ValueError("Incomplete output")
    except (ValueError, TypeError, KeyError):
        return {**result, "items": [], "error": choice["finish_reason"], "raw": raw}

    speakers = {turn["id"]: turn["speakerId"] for turn in case["turns"]}
    valid = {}
    rejected = 0
    for item in content["items"]:
        ids = item.get("ids") if isinstance(item, dict) else None
        if (not isinstance(ids, list) or len(ids) != 2 or
                any(type(n) is not int or n not in speakers for n in ids) or
                speakers[ids[0]] == speakers[ids[1]] or
                not all(isinstance(item.get(k), str) and item[k].strip() for k in ("left", "right", "question"))):
            rejected += 1
            continue
        valid.setdefault(tuple(sorted(ids)), item)
    return {**result, "items": list(valid.values()), "rejected": rejected}


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("cases", type=Path)
    parser.add_argument("output", type=Path)
    parser.add_argument("--endpoint", required=True)
    args = parser.parse_args()
    cases = json.loads(args.cases.read_text(encoding="utf8"))
    done = {(d["mode"], d["key"]) for d in
            map(json.loads, args.output.read_text(encoding="utf8").splitlines())} if args.output.exists() else set()
    with args.output.open("a", encoding="utf8") as out:
        for mode in ("given", "blind"):
            for case in cases:
                key = case["key"]
                if (mode, key) in done or (mode == "given" and not case.get("pair")):
                    continue
                row = {"mode": mode, "key": key, **query(args.endpoint, case, mode == "given")}
                print(json.dumps(row, ensure_ascii=False), file=out, flush=True)
                print(mode, key, len(row["items"]), row.get("error", ""), flush=True)


if __name__ == "__main__":
    main()
