"""Prepare a compact copy of a recording for the normal LeCodes QR import."""
import argparse
import math
from pathlib import Path
from tempfile import NamedTemporaryFile

import av

MAX_BYTES = 10 * 1024 * 1024
MAX_SECONDS = 90 * 60
RATE = 16_000


def duration(container):
    if not container.streams.audio:
        raise ValueError("В файле нет звуковой дорожки.")
    stream = container.streams.audio[0]
    if stream.duration is not None:
        return float(stream.duration * stream.time_base)
    if container.duration is not None:
        return container.duration / av.time_base
    raise ValueError("Не удалось определить длительность записи.")


def prepare(source: Path, output: Path) -> Path:
    if output.exists():
        raise FileExistsError(output)
    with av.open(str(source)) as original:
        seconds = duration(original)
        if not 0 < seconds <= MAX_SECONDS:
            raise ValueError("Поддерживаются записи длительностью до 90 минут.")
        bitrate = min(40_000, math.floor(9 * 1024 * 1024 * 8 / seconds / 1000) * 1000)
        with NamedTemporaryFile(dir=output.parent, suffix=".ogg", delete=False) as temporary:
            temp_path = Path(temporary.name)
        try:
            with av.open(str(temp_path), mode="w", format="ogg") as compact:
                voice = compact.add_stream("libopus", rate=RATE)
                voice.layout = "mono"
                voice.bit_rate = bitrate
                voice.codec_context.options = {"application": "voip", "vbr": "off"}
                resample = av.AudioResampler(format="s16", layout="mono", rate=RATE)
                for sample in original.decode(audio=0):
                    for frame in resample.resample(sample):
                        compact.mux(voice.encode(frame))
                for frame in resample.resample(None):
                    compact.mux(voice.encode(frame))
                compact.mux(voice.encode(None))
            if not 0 < temp_path.stat().st_size <= MAX_BYTES:
                raise ValueError("Сжатая копия превышает лимит LeCodes.")
            with av.open(str(temp_path)) as compact:
                if not math.isclose(duration(compact), seconds, abs_tol=0.3):
                    raise ValueError("Длительность исходной записи и копии не совпала.")
            temp_path.rename(output)
            return output
        finally:
            temp_path.unlink(missing_ok=True)


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("files", nargs="+", type=Path)
    parser.add_argument("--output", required=True, type=Path)
    args = parser.parse_args()
    args.output.mkdir(parents=True, exist_ok=True)
    success = 0
    for source in args.files:
        target = args.output / (source.stem + ".ogg")
        try:
            result = prepare(source, target)
            print(f"{result.name}: {result.stat().st_size / (1024 * 1024):.2f} МиБ")
            success += 1
        except FileExistsError:
            print(f"{target.name}: копия уже существует.")
        except (OSError, ValueError, av.error.FFmpegError) as error:
            print(f"{source.name}: {error}")
    print(f"Готово: {success} из {len(args.files)}.")
    return int(success != len(args.files))


if __name__ == "__main__":
    raise SystemExit(main())
