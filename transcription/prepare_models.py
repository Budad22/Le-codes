"""Download and verify the local models used to split speaker turns."""
from hashlib import file_digest
from pathlib import Path
import os
import shutil
import tarfile
from tempfile import TemporaryDirectory
from urllib.request import urlopen

BASE = "https://github.com/k2-fsa/sherpa-onnx/releases/download/"
SEGMENTATION = Path("sherpa-onnx-pyannote-segmentation-3-0/model.onnx")
SEGMENTATION_SHA = "220ad67ca923bef2fa91f2390c786097bf305bceb5e261d4af67b38e938e1079"
ARCHIVE_SHA = "24615ee884c897d9d2ba09bb4d30da6bb1b15e685065962db5b02e76e4996488"
EMBEDDING = Path("3dspeaker_speech_eres2net_base_sv_zh-cn_3dspeaker_16k.onnx")
EMBEDDING_SHA = "f1ee61be04000b50392a63442e5dd9feaea7e81dddd494d3647cf1c3d88a1498"


def verified(path: Path, expected: str) -> bool:
    if not path.is_file():
        return False
    with path.open("rb") as source:
        return file_digest(source, "sha256").hexdigest() == expected


def download(release_path: str, target: Path, digest: str):
    print(f"Downloading {target.name}…", flush=True)
    with urlopen(BASE + release_path, timeout=60) as response, target.open("wb") as output:
        shutil.copyfileobj(response, output)
    if not verified(target, digest):
        raise ValueError(f"Checksum mismatch for {target.name}")


def prepare(directory: Path):
    directory.mkdir(parents=True, exist_ok=True)
    for model, digest in ((SEGMENTATION, SEGMENTATION_SHA), (EMBEDDING, EMBEDDING_SHA)):
        target = directory / model
        if verified(target, digest):
            print(f"Verified {model}", flush=True)
            continue
        with TemporaryDirectory(dir=directory) as path:
            temporary = Path(path) / model.name
            if model == SEGMENTATION:
                archive = Path(path) / "segmentation.tar.bz2"
                release = f"speaker-segmentation-models/{model.parent.name}.tar.bz2"
                download(release, archive, ARCHIVE_SHA)
                with tarfile.open(archive, "r:bz2") as package:
                    with package.extractfile(model.as_posix()) as source, temporary.open("wb") as output:
                        shutil.copyfileobj(source, output)
                if not verified(temporary, digest):
                    raise ValueError(f"Checksum mismatch for {model}")
            else:
                download(f"speaker-recongition-models/{model.name}", temporary, digest)
            target.parent.mkdir(parents=True, exist_ok=True)
            temporary.replace(target)
            print(f"Verified {model}", flush=True)


if __name__ == "__main__":
    prepare(Path(os.environ.get("MEETING_MODELS", "models")))
