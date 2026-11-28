"""Install the offline app and verify its private data directory over USB."""
import argparse
import hashlib
import json
from pathlib import Path
import re
import subprocess

PACKAGE = "org.lecodes.meeting"
BASE = "/sdcard/Android/data/" + PACKAGE + "/files"


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--adb", default="adb")
    parser.add_argument("--serial")
    args = parser.parse_args()
    root = Path(__file__).resolve().parent
    manifest = json.loads((root / "files.json").read_text(encoding="utf-8"))
    devices = [line.split()[0] for line in subprocess.check_output([args.adb, "devices"], text=True).splitlines()
               if re.match(r"^\S+\s+device$", line)]
    serial = args.serial or (devices[0] if len(devices) == 1 else None)
    if not serial or serial not in devices:
        parser.error("Выберите подключённый Android через --serial. Список устройств: " + ", ".join(devices))
    adb = [args.adb, "-s", serial]
    apk = root / "Meeting.apk"
    if hashlib.sha256(apk.read_bytes()).hexdigest() != manifest["apk_sha256"]:
        raise ValueError("Ошибка контрольной суммы Meeting.apk")
    subprocess.run(adb + ["install", "-r", str(apk)], check=True)
    for rel, record in manifest["files"].items():
        if not re.fullmatch(r"(weights|web)/[a-zA-Z0-9_./-]+", rel) or ".." in Path(rel).parts:
            raise ValueError("Некорректное имя в манифесте")
        target = BASE + "/" + rel
        if subprocess.run(adb + ["shell", "sha256sum", target], capture_output=True, text=True).stdout.split()[:1] == [record["sha256"]]:
            continue
        print("Устанавливаю", rel, flush=True)
        subprocess.run(adb + ["shell", "mkdir", "-p", target.rsplit("/", 1)[0]], check=True)
        temporary = target + ".partial"
        subprocess.run(adb + ["push", str(root / rel), temporary], check=True)
        if subprocess.check_output(adb + ["shell", "sha256sum", temporary], text=True).split()[0] != record["sha256"]:
            raise ValueError("Ошибка контрольной суммы на телефоне: " + rel)
        subprocess.run(adb + ["shell", "mv", temporary, target], check=True)
    for name in ("web/remote-config.json", "web/remote-cert.pem"):
        if name not in manifest["files"]:
            subprocess.run(adb + ["shell", "rm", "-f", BASE + "/" + name], check=True)
    # Vite gives every new entry bundle a new filename. Retire previous bundles
    # only after every file of the new version has passed the device-side check.
    assets = BASE + "/web/assets"
    installed = subprocess.check_output(adb + ["shell", "ls", "-1", assets], text=True).splitlines()
    for name in installed:
        if re.fullmatch(r"index-[a-zA-Z0-9_-]{8}\.(?:js|css)", name) and "web/assets/" + name not in manifest["files"]:
            subprocess.run(adb + ["shell", "rm", "-f", assets + "/" + name], check=True)
    # These files belong to the recognizer. Switching encoders must not leave
    # the previous weight pack or prediction network in the installed payload.
    speech = "web/speech-assets/"
    installed_speech = subprocess.check_output(adb + ["shell", "ls", "-1", BASE + "/" + speech],
                                               text=True).splitlines()
    for name in installed_speech:
        if re.fullmatch(r"(?:weights\.q[45]|predict\.onnx)(?:\.gz)?|alphabet\.json|tokens\.txt", name):
            if speech + name not in manifest["files"]:
                subprocess.run(adb + ["shell", "rm", "-f", BASE + "/" + speech + name], check=True)
    for rel in manifest["files"]:
        if re.fullmatch(r"web/speech-assets/[a-zA-Z0-9_-]+\.(?:wasm|onnx|q4|data)\.gz", rel):
            previous = rel[:-3]
            if previous not in manifest["files"]:
                subprocess.run(adb + ["shell", "rm", "-f", BASE + "/" + previous], check=True)
    # ADB owns the descendants it created. The app-specific parent stays scoped to
    # this package, while its own process must be able to traverse these directories.
    folders = [BASE + "/web"]
    if not manifest.get("remote_detection"):
        folders.append(BASE + "/weights")
    subprocess.run(adb + ["shell", "chmod", "-R", "a+rX", *folders], check=True)
    subprocess.run(adb + ["shell", "am", "start", "-n", PACKAGE + "/.MeetingActivity"], check=True)
    print("Готово. Откройте диктофон. USB можно отключить.")


if __name__ == "__main__":
    main()
