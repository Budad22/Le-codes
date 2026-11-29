"""Recreate the held-out ESC transcript excerpts from the corpus's public search form."""
import argparse
import hashlib
import json
from pathlib import Path
from urllib.parse import urlencode
from urllib.request import Request, urlopen


def episode_rows(name):
    collected = []
    while True:
        query = urlencode({"sfname": name, "offset": len(collected), "limit": 100}).encode()
        with urlopen(Request("https://esc-corpus.ru/api/transcripts/filter", data=query), timeout=30) as reply:
            batch = json.load(reply)
        collected.extend(batch)
        if len(batch) < 100:
            return collected


def prepare(catalog):
    episodes = {}
    cases = []
    for case in catalog["cases"]:
        episode = case["episode"]
        if episode not in episodes:
            episodes[episode] = episode_rows(episode)
        first, last = case["rows"]
        turns = [{"id": i, "speakerId": row["sCode"], "time": row["time"], "text": row["transcription"].strip()}
                 for i, row in enumerate(episodes[episode][first-1:last], 1)]
        check = json.dumps(turns, ensure_ascii=False, sort_keys=True).encode("utf-8")
        if hashlib.sha256(check).hexdigest() != case["sha256"]:
            raise ValueError(f"Source transcript has changed for {episode} rows {first}–{last}")
        cases.append({"key": f"{episode}/{first}", "turns": turns, "topic": case.get("topic"),
                      "sides": [[n-first+1 for n in group] for group in case["sides"]]})
        if "state" in case:
            cases[-1]["state"] = case["state"]
    return cases


if __name__ == "__main__":
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("output", type=Path)
    parser.add_argument("--catalog", type=Path, default=Path(__file__).with_name("esc-conversations.json"))
    args = parser.parse_args()
    args.output.write_text(json.dumps(prepare(json.loads(args.catalog.read_text())), ensure_ascii=False), encoding="utf-8")
