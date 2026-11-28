"""Build the arm64 Android launcher and its offline data folder from verified local inputs."""
import argparse
import gzip
import hashlib
import json
import os
from pathlib import Path
import shutil
import subprocess
import tempfile
from zipfile import ZIP_DEFLATED, ZipFile

ROOT = Path(__file__).resolve().parent
LIBRARIES = ["llama-server", "libllama-server-impl.so", "libllama-common.so", "libmtmd.so", "libllama.so",
             "libggml.so", "libggml-base.so", "libggml-cpu-android_armv8.0_1.so", "libggml-cpu-android_armv8.2_1.so"]


def digest(path):
    checksum = hashlib.sha256()
    with path.open("rb") as stream:
        for chunk in iter(lambda: stream.read(1024 * 1024), b""):
            checksum.update(chunk)
    return checksum.hexdigest()


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    for name in ["platform", "tools", "runtime", "web", "weights", "output", "keystore"]:
        parser.add_argument("--" + name, type=Path, required=True)
    args = parser.parse_args()
    output = args.output.resolve()
    if output.exists():
        raise ValueError("Supply a new output directory so a verified release cannot be partially overwritten")
    output.parent.mkdir(parents=True, exist_ok=True)
    with tempfile.TemporaryDirectory(dir=output.parent) as workspace:
        work = Path(workspace)
        release = work / "release"
        release.mkdir()
        classes, dex = work / "classes", work / "dex"
        classes.mkdir()
        dex.mkdir()
        subprocess.run(["javac", "--release", "8", "-Xlint:-options", "-encoding", "UTF-8",
                        "-classpath", args.platform, "-d", classes, *sorted((ROOT / "src").rglob("*.java"))], check=True)
        sources = work / "classes.jar"
        subprocess.run(["jar", "cf", sources, "-C", classes, "."], check=True)
        subprocess.run([args.tools / "d8", "--min-api", "29", "--lib", args.platform,
                        "--output", dex, sources], check=True)
        apk = work / "unsigned.apk"
        subprocess.run([args.tools / "aapt2", "link", "-I", args.platform, "--manifest",
                        ROOT / "AndroidManifest.xml", "-o", apk], check=True)
        native_bytes = 0
        with ZipFile(apk, "a", compression=ZIP_DEFLATED) as package:
            package.write(dex / "classes.dex", "classes.dex")
            for name in LIBRARIES:
                file = args.runtime / name
                native_bytes += file.stat().st_size
                archive_name = "libmeeting-server.so" if name == "llama-server" else name
                package.write(file, "lib/arm64-v8a/" + archive_name)
        aligned = work / "aligned.apk"
        subprocess.run([args.tools / "zipalign", "-P", "16", "-f", "4", apk, aligned], check=True)
        signed = release / "Meeting.apk"
        subprocess.run([args.tools / "apksigner", "sign", "--ks", args.keystore,
                        "--ks-pass", "env:MEETING_SIGNING_PASSWORD", "--v4-signing-enabled", "false",
                        "--out", signed, aligned], check=True)
        subprocess.run([args.tools / "apksigner", "verify", signed], check=True)
        files = {}
        for src in sorted(args.web.rglob("*")):
            if not src.is_file():
                continue
            rel = src.relative_to(args.web)
            # The native text engine replaces these optional browser-only runtimes.
            if src.name == "meeting-sw.js" or (rel.parts[0] == "assets" and
                    src.name.startswith(("wllama-", "gpu-meeting-"))):
                continue
            dest = release / "web" / rel
            dest.parent.mkdir(parents=True, exist_ok=True)
            if rel.as_posix() == "index.html":
                # The exact inference origin is authorized by the native server per launch.
                html = src.read_text().replace("connect-src 'self' ", "connect-src 'self' http://127.0.0.1:* ")
                dest.write_text(html, encoding="utf-8")
            elif rel.parts[0] == "speech-assets" and src.suffix in {".wasm", ".onnx", ".q4", ".data"}:
                with src.open("rb") as original, dest.with_name(dest.name + ".gz").open("wb") as packed:
                    with gzip.GzipFile(filename="", fileobj=packed, mode="wb", compresslevel=6, mtime=0) as archive:
                        shutil.copyfileobj(original, archive, length=1024 * 1024)
            else:
                shutil.copyfile(src, dest)
        (release / "weights").mkdir()
        names = [f"meeting-iq4-{i:05}-of-00005.gguf" for i in range(1, 6)] + ["meeting-adapter.gguf", "meeting-verifier.gguf"]
        for name in names:
            src = args.weights / name
            dest = release / "weights" / name
            try:
                os.link(src, dest)
            except OSError:
                shutil.copyfile(src, dest)
        for folder in ["web", "weights"]:
            for file in sorted((release / folder).rglob("*")):
                if file.is_file():
                    files[file.relative_to(release).as_posix()] = {"bytes": file.stat().st_size, "sha256": digest(file)}
        manifest = {"apk_sha256": digest(signed), "extracted_native_bytes": native_bytes, "files": files}
        (release / "files.json").write_text(json.dumps(manifest, indent=2), encoding="utf-8")
        for name in ["install.py", "README.txt"]:
            shutil.copyfile(ROOT / name, release / name)
        shutil.copytree(args.weights / "licenses", release / "licenses")
        asr = json.loads((args.web / "speech-assets/asr.json").read_text())["model"]
        artifacts = json.loads((ROOT.parents[3] / "engine/speech/browser-assets.json").read_text())
        (release / "licenses/speech-sources.json").write_text(json.dumps(
            [item for item in artifacts if item.get("recognizer", asr) == asr], indent=2) + "\n", encoding="utf-8")
        shutil.copyfile(ROOT / "native-source.json", release / "licenses/native-source.json")
        download_bytes = sum(f.stat().st_size for f in release.rglob("*") if f.is_file())
        install_bytes = signed.stat().st_size + native_bytes + sum(f["bytes"] for f in files.values())
        if max(download_bytes, install_bytes) > 2_500_000_000:
            raise ValueError(f"Size limit exceeded: package {download_bytes}, installed payload {install_bytes}")
        release.rename(output)
        print(f"Package {download_bytes} bytes. Installed APK, extracted native libraries and data {install_bytes} bytes.")


if __name__ == "__main__":
    main()
