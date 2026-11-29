"""Prepare pinned local speech assets before building the browser app."""
import argparse
import hashlib
import json
import re
import shutil
import subprocess
import tarfile
import tempfile
from pathlib import Path

PROJECT = Path(__file__).resolve().parents[3]
DEST = Path(__file__).resolve().parent / "web/public/speech-assets"


def replace_embedding(directory, embedding):
    """Rebuild Emscripten's data archive and byte index with the selected speaker model."""
    base = "sherpa-onnx-wasm-main-speaker-diarization"
    package = directory / (base + ".data")
    loader = directory / (base + ".js")
    original = package.read_bytes()
    script = loader.read_text()
    entry = re.compile(r'filename:"(/[^"]+)",start:(\d+),end:(\d+)')
    names = [match[0] for match in entry.findall(script)]
    if names != ["/README.md", "/embedding.onnx", "/segmentation.onnx"]:
        raise ValueError("Unexpected diarization archive index")
    updated = bytearray()
    embedding_range = {}

    def replace(match):
        name, start, end = match.groups()
        data = embedding.read_bytes() if name == "/embedding.onnx" else original[int(start):int(end)]
        offset = len(updated)
        updated.extend(data)
        if name == "/embedding.onnx":
            embedding_range.update(offset=offset, length=len(data))
        return f'filename:"{name}",start:{offset},end:{len(updated)}'

    script = entry.sub(replace, script)
    size = f"remote_package_size:{len(original)}"
    if script.count(size) != 1:
        raise ValueError("Unexpected diarization archive size declaration")
    loader.write_text(script.replace(size, f"remote_package_size:{len(updated)}"))
    package.write_bytes(updated)
    (directory / "embedding-range.json").write_text(json.dumps(embedding_range), encoding="utf-8")


def prepare(recognizer):
    artifacts = json.loads((PROJECT / "engine/speech/browser-assets.json").read_text())
    DEST.mkdir(parents=True, exist_ok=True)
    for artifact in artifacts:
        if artifact.get("recognizer", recognizer) != recognizer:
            continue
        with tempfile.TemporaryDirectory(dir=DEST.parent) as temporary:
            archive = Path(temporary) / "download"
            subprocess.run(["curl", "-fLsS", "--retry", "3", "-o", str(archive), artifact["url"]], check=True)
            if hashlib.sha256(archive.read_bytes()).hexdigest() != artifact["sha256"]:
                raise ValueError(f"Ошибка контрольной суммы для {artifact['url']}")
            if artifact.get("replace_diarizer_embedding"):
                replace_embedding(DEST, archive)
                continue
            if "file" in artifact:
                dest = DEST / artifact["file"]
                dest.parent.mkdir(parents=True, exist_ok=True)
                archive.replace(dest)
                continue
            with tarfile.open(archive) as bundle:
                for member, target in artifact["members"].items():
                    dest = DEST / target
                    unpacked = Path(temporary) / dest.name
                    with bundle.extractfile(member) as src, unpacked.open("wb") as dst:
                        shutil.copyfileobj(src, dst)
                    if target == "model.onnx" and artifact.get("packed_files"):
                        from pack_giga import pack_weights

                        packed = Path(temporary) / "packed"
                        packed.mkdir()
                        pack_weights(unpacked, packed)
                        for name, digest in artifact["packed_files"].items():
                            if hashlib.sha256((packed / name).read_bytes()).hexdigest() != digest:
                                raise ValueError(f"Unexpected packed model hash for {name}")
                        for name in artifact["packed_files"]:
                            (packed / name).replace(DEST / name)
                        continue
                    if target == "model.onnx" and "packed_sha256" in artifact:
                        from pack_speech import pack_weights

                        packed = Path(temporary) / "packed.onnx"
                        pack_weights(unpacked, packed)
                        if hashlib.sha256(packed.read_bytes()).hexdigest() != artifact["packed_sha256"]:
                            raise ValueError("Unexpected packed model hash")
                        unpacked = packed
                    unpacked.replace(dest)
    if recognizer == "t-one":
        for name in ("weights.q4", "weights.json"):
            (DEST / name).unlink(missing_ok=True)
    (DEST / "asr.json").write_text(json.dumps({"model": recognizer}), encoding="utf-8")


if __name__ == "__main__":
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--asr", choices=["t-one", "giga"], default="giga")
    prepare(parser.parse_args().asr)
