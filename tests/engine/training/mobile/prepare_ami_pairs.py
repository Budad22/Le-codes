"""Extract linked two-speaker turns from the AMI manual annotations v1.6.2 (CC BY 4.0)."""
import argparse
from collections import Counter
import hashlib
import json
from pathlib import Path
import re
import xml.etree.ElementTree as ET
from zipfile import ZipFile

NITE = "{http://nite.sourceforge.net/}"
SOURCE = "https://groups.inf.ed.ac.uk/ami/AMICorpusAnnotations/ami_public_manual_1.6.2.zip"


def ids(pointer):
    return re.findall(r"id\(([^)]+)\)", pointer.get("href", ""))


def utterances(archive, meeting):
    turns = {}
    for name in archive.namelist():
        if not name.startswith(f"dialogueActs/{meeting}.") or not name.endswith(".dialog-act.xml"):
            continue
        _, speaker, _ = Path(name).name.split(".", 2)
        elements = list(ET.fromstring(archive.read(f"words/{meeting}.{speaker}.words.xml")))
        positions = {word.get(NITE + "id"): i for i, word in enumerate(elements)}
        for turn in ET.fromstring(archive.read(name)):
            words = []
            for child in turn.findall(NITE + "child"):
                span = ids(child)
                if not span or span[0] not in positions or span[-1] not in positions:
                    continue
                for word in elements[positions[span[0]]:positions[span[-1]] + 1]:
                    if word.tag == "w" and word.text:
                        words.append(word.text)
            if words:
                text = re.sub(r"\s+([,.?!;:])", r"\1", " ".join(words))
                turns[turn.get(NITE + "id")] = (speaker, text)
    return turns


def pairs(archive):
    for name in sorted(archive.namelist()):
        if not name.endswith(".adjacency-pairs.xml"):
            continue
        meeting = Path(name).name.split(".")[0]
        turns = utterances(archive, meeting)
        team = re.sub(r"[a-z]$", "", meeting)
        bucket = int.from_bytes(hashlib.sha256(team.encode()).digest()[:4], "big") % 10
        split = "test" if bucket == 0 else "validation" if bucket == 1 else "train"
        for link in ET.fromstring(archive.read(name)):
            roles = {}
            for pointer in link.findall(NITE + "pointer"):
                roles.setdefault(pointer.get("role"), []).extend(ids(pointer))
            if any(len(roles.get(role, [])) != 1 for role in ("type", "source", "target")):
                continue
            label = {"apt_1": "support", "apt_2": "objection", "apt_5": "elaboration"}.get(roles["type"][0])
            a, b = (turns.get(roles[k][0]) for k in ("source", "target"))
            if not label or not a or not b or a[0] == b[0]:
                continue
            yield dict(id=link.get(NITE + "id"), team=team, split=split, relation=label,
                       source=roles["source"][0], target=roles["target"][0], left=a[1], right=b[1])


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("archive", type=Path)
    parser.add_argument("output", type=Path)
    args = parser.parse_args()
    counts = Counter()
    with ZipFile(args.archive) as archive, args.output.open("w", encoding="utf8") as out:
        for row in pairs(archive):
            print(json.dumps(row, ensure_ascii=False), file=out)
            counts[row["split"], row["relation"]] += 1
    print("AMI Meeting Corpus, manual annotations 1.6.2, CC BY 4.0", SOURCE)
    print("SHA-256", hashlib.sha256(args.archive.read_bytes()).hexdigest())
    print(sorted(counts.items()))


if __name__ == "__main__":
    main()
