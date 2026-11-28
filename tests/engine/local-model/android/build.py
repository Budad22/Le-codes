"""Build the arm64 Android launcher and its offline data folder from verified local inputs."""
import argparse
import gzip
import hashlib
from ipaddress import IPv4Address, IPv4Network
import json
import os
from pathlib import Path
import re
import shutil
import subprocess
import tempfile
from zipfile import ZIP_DEFLATED, ZipFile
from urllib.parse import urlsplit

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
    for name in ["platform", "tools", "web", "output", "keystore"]:
        parser.add_argument("--" + name, type=Path, required=True)
    parser.add_argument("--runtime", type=Path)
    parser.add_argument("--weights", type=Path)
    parser.add_argument("--remote-origin")
    parser.add_argument("--remote-certificate", type=Path)
    parser.add_argument("--speech-assets", type=Path,
                        help="Override speech assets, including verified gzip assets from a previous build")
    args = parser.parse_args()
    if args.remote_certificate and not args.remote_origin:
        parser.error("--remote-certificate requires --remote-origin")
    if args.remote_origin:
        if args.remote_certificate:
            try:
                host = urlsplit(args.remote_origin).hostname or ""
                in_tailnet = IPv4Address(host) in IPv4Network("100.64.0.0/10")
            except ValueError:
                in_tailnet = False
            if not in_tailnet or not re.fullmatch(r"https://[0-9.]+:[0-9]{1,5}", args.remote_origin):
                parser.error("Pinned HTTPS requires a tailnet IPv4 origin with an explicit port")
        elif not re.fullmatch(r"https://[a-z0-9.-]+\.ts\.net(?::[0-9]{1,5})?", args.remote_origin):
            parser.error("--remote-origin must be an HTTPS origin on the tailnet")
    elif not args.runtime or not args.weights:
        parser.error("Local detection requires --runtime and --weights")
    speech = args.speech_assets or args.web / "speech-assets"
    asr = json.loads((speech / "asr.json").read_text(encoding="utf-8"))["model"]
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
            for name in ([] if args.remote_origin else LIBRARIES):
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
        web_entries = ((src, src.relative_to(args.web)) for src in sorted(args.web.rglob("*")) if src.is_file())
        entries = [(src, rel) for src, rel in web_entries if rel.parts[0] != "speech-assets"]
        entries.extend((src, Path("speech-assets") / src.relative_to(speech))
                       for src in sorted(speech.rglob("*")) if src.is_file())
        for src, rel in entries:
            # The native text engine replaces these optional browser-only runtimes.
            if src.name == "meeting-sw.js" or (rel.parts[0] == "assets" and
                    src.name.startswith(("wllama-", "gpu-meeting-"))):
                continue
            dest = release / "web" / rel
            dest.parent.mkdir(parents=True, exist_ok=True)
            if rel.as_posix() == "index.html":
                html = src.read_text(encoding="utf-8")
                if not args.remote_certificate:
                    connect = args.remote_origin or "http://127.0.0.1:*"
                    html = html.replace("connect-src 'self' ", "connect-src 'self' " + connect + " ")
                dest.write_text(html, encoding="utf-8")
            elif rel.parts[0] == "speech-assets" and src.suffix in {".wasm", ".onnx", ".q4", ".data"}:
                with src.open("rb") as original, dest.with_name(dest.name + ".gz").open("wb") as packed:
                    with gzip.GzipFile(filename="", fileobj=packed, mode="wb", compresslevel=6, mtime=0) as archive:
                        shutil.copyfileobj(original, archive, length=1024 * 1024)
            else:
                shutil.copyfile(src, dest)
        (release / "weights").mkdir()
        names = [f"meeting-iq4-{i:05}-of-00005.gguf" for i in range(1, 6)] + ["meeting-adapter.gguf", "meeting-verifier.gguf"]
        for name in ([] if args.remote_origin else names):
            src = args.weights / name
            dest = release / "weights" / name
            try:
                os.link(src, dest)
            except OSError:
                shutil.copyfile(src, dest)
        if args.remote_origin:
            pinned = args.remote_certificate is not None
            (release / "web/remote-config.json").write_text(
                json.dumps({"origin": args.remote_origin, "pinned": pinned}), encoding="utf-8")
            if pinned:
                shutil.copyfile(args.remote_certificate, release / "web/remote-cert.pem")
        for folder in ["web", "weights"]:
            for file in sorted((release / folder).rglob("*")):
                if file.is_file():
                    files[file.relative_to(release).as_posix()] = {"bytes": file.stat().st_size, "sha256": digest(file)}
        manifest = {"apk_sha256": digest(signed), "extracted_native_bytes": native_bytes, "files": files,
                    "remote_detection": bool(args.remote_origin)}
        (release / "files.json").write_text(json.dumps(manifest, indent=2), encoding="utf-8")
        for name in ["install.py", "README.txt"]:
            shutil.copyfile(ROOT / name, release / name)
        if args.remote_origin:
            (release / "licenses").mkdir()
        else:
            shutil.copytree(args.weights / "licenses", release / "licenses")
        artifacts = json.loads((ROOT.parents[3] / "engine/speech/browser-assets.json").read_text())
        (release / "licenses/speech-sources.json").write_text(json.dumps(
            [item for item in artifacts if item.get("recognizer", asr) == asr], indent=2) + "\n", encoding="utf-8")
        if not args.remote_origin:
            shutil.copyfile(ROOT / "native-source.json", release / "licenses/native-source.json")
        download_bytes = sum(f.stat().st_size for f in release.rglob("*") if f.is_file())
        install_bytes = signed.stat().st_size + native_bytes + sum(f["bytes"] for f in files.values())
        if max(download_bytes, install_bytes) > 2_500_000_000:
            raise ValueError(f"Size limit exceeded: package {download_bytes}, installed payload {install_bytes}")
        release.rename(output)
        print(f"Package {download_bytes} bytes. Installed APK, extracted native libraries and data {install_bytes} bytes.")


if __name__ == "__main__":
    main()
