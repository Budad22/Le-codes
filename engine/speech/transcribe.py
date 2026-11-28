"""Offline two-speaker WAV transcription with timestamped, attributable utterances."""
import argparse
import json
import math
import wave
from pathlib import Path

import numpy as np
import sherpa_onnx


def read_wav(filename):
    with wave.open(str(filename), "rb") as stream:
        if stream.getsampwidth() != 2 or stream.getcomptype() != "NONE":
            raise ValueError("Нужен WAV PCM 16 бит")
        samples = np.frombuffer(stream.readframes(stream.getnframes()), dtype="<i2")
        audio = samples.astype(np.float32).reshape(-1, stream.getnchannels()).mean(axis=1) / 32768
        rate = stream.getframerate()
    if rate != 16000 and len(audio):
        # Band-limited resampling avoids aliasing in voice embeddings.
        from scipy.signal import resample_poly
        factor = math.gcd(rate, 16000)
        audio = resample_poly(audio, 16000 // factor, rate // factor)
    return np.asarray(audio, dtype=np.float32)


def slices(audio, start, end):
    # Choose a short quiet interval near Whisper's context limit for long monologues.
    while end - start > 26 * 16000:
        edge = start + 22 * 16000
        frames = audio[edge:edge + 4 * 16000].reshape(-1, 320)
        cut = edge + int(np.argmin((frames ** 2).mean(axis=1))) * 320 + 160
        yield start, cut
        start = cut
    if end > start:
        yield start, end


def transcribe(audio, models, language="ru", threads=2):
    if not len(audio) or not np.any(audio):
        return []
    segmentation = sherpa_onnx.OfflineSpeakerSegmentationModelConfig(
        pyannote=sherpa_onnx.OfflineSpeakerSegmentationPyannoteModelConfig(model=str(models["segmentation"])),
        num_threads=threads)
    config = sherpa_onnx.OfflineSpeakerDiarizationConfig(
        segmentation=segmentation,
        embedding=sherpa_onnx.SpeakerEmbeddingExtractorConfig(model=str(models["embedding"]), num_threads=threads),
        clustering=sherpa_onnx.FastClusteringConfig(num_clusters=2))
    diarizer = sherpa_onnx.OfflineSpeakerDiarization(config)
    segments = diarizer.process(audio).sort_by_start_time()
    del diarizer
    if not segments:
        return []
    recognizer = sherpa_onnx.OfflineRecognizer.from_whisper(
        encoder=str(models["encoder"]), decoder=str(models["decoder"]), tokens=str(models["tokens"]),
        language=language, num_threads=threads)
    turns = []
    speakers = {}
    for i, segment in enumerate(segments):
        speaker = speakers.setdefault(segment.speaker, f"Участник {len(speakers) + 1}")
        start, end = round(segment.start * 16000), min(len(audio), round(segment.end * 16000))
        for a, b in slices(audio, start, end):
            overlapping = any(j != i and other.speaker != segment.speaker and
                              min(b / 16000, other.end) - max(a / 16000, other.start) > .12
                              for j, other in enumerate(segments))
            stream = recognizer.create_stream()
            stream.accept_waveform(16000, audio[a:b])
            recognizer.decode_stream(stream)
            text = stream.result.text.strip()
            if text:
                turns.append(dict(id=len(turns) + 1, speakerId=speaker, text=text,
                                  startMs=round(a / 16), endMs=round(b / 16), overlap=overlapping))
    return turns


if __name__ == "__main__":
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("recording", type=Path)
    for name in ("segmentation", "embedding", "encoder", "decoder", "tokens"):
        parser.add_argument("--" + name, type=Path, required=True)
    parser.add_argument("--language", default="ru")
    args = parser.parse_args()
    print(json.dumps(transcribe(read_wav(args.recording), vars(args), args.language),
                     ensure_ascii=False, indent=2))
