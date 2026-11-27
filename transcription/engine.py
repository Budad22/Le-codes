"""Audio decoding, verbatim ASR and word-to-speaker alignment."""
from dataclasses import dataclass
from pathlib import Path
from typing import BinaryIO
import os

import av
import numpy as np
import sherpa_onnx
from faster_whisper import WhisperModel

SAMPLE_RATE = 16_000
MAX_SECONDS = 60 * 60


class InvalidAudio(ValueError):
    pass


class AudioTooLong(InvalidAudio):
    pass


@dataclass(frozen=True)
class Word:
    start: float
    end: float
    text: str


@dataclass(frozen=True)
class Voice:
    start: float
    end: float
    speaker: int


def read_audio(source: BinaryIO) -> np.ndarray:
    resample = av.AudioResampler(format="fltp", layout="mono", rate=SAMPLE_RATE)
    chunks = []
    samples = 0

    def collect(frames):
        nonlocal samples
        for frame in frames:
            samples += frame.samples
            if samples > MAX_SECONDS * SAMPLE_RATE:
                raise AudioTooLong("Audio exceeds one hour")
            chunks.append(frame.to_ndarray().reshape(-1))

    try:
        with av.open(source) as container:
            if not container.streams.audio:
                raise InvalidAudio("No audio track")
            for frame in container.decode(audio=0):
                frame.pts = None
                collect(resample.resample(frame))
            collect(resample.resample(None))
    except av.error.FFmpegError as cause:
        raise InvalidAudio("Unreadable audio") from cause
    if not chunks:
        raise InvalidAudio("Empty audio")
    return np.concatenate(chunks)


def speaker_at(word: Word, candidates: list[Voice]) -> int | None:
    scores: dict[int, float] = {}
    sustained: set[int] = set()
    # A punctuation token can have a zero-length timestamp.
    left, right = word.start, max(word.end, word.start + 0.02)
    for voice in candidates:
        overlap = min(right, voice.end) - max(left, voice.start)
        if overlap > 0:
            scores[voice.speaker] = scores.get(voice.speaker, 0.0) + overlap
            # Prefer sustained speech over a brief competing label at a word boundary.
            if voice.end - voice.start >= 0.33 and overlap >= min(0.075, (right - left) * 0.25):
                sustained.add(voice.speaker)
    if sustained:
        scores = {speaker: scores[speaker] for speaker in sustained}
    if scores:
        ranked = sorted(scores, key=scores.__getitem__, reverse=True)
        if len(ranked) == 1 or scores[ranked[0]] > scores[ranked[1]] * 1.25:
            return ranked[0]
        return None

    # Allow a small timestamp mismatch at the start/end of a word.
    nearby = {v.speaker for v in candidates if max(v.start - right, left - v.end) <= 0.22}
    return next(iter(nearby)) if len(nearby) == 1 else None


def dialogue(words: list[Word], voices: list[Voice]) -> list[dict]:
    turns = []
    active = []
    next_voice = 0
    parts = []
    length = 0
    start = end = 0.0
    speaker = None

    def flush():
        text = "".join(parts).strip()
        if not text:
            return
        turn = {"id": f"turn-{len(turns) + 1}", "text": text,
                "startMs": round(start * 1000), "endMs": round(end * 1000)}
        if speaker is not None:
            turn["speakerId"] = str(speaker)
        turns.append(turn)

    for word in words:
        if not word.text.strip():
            continue
        while next_voice < len(voices) and voices[next_voice].start <= word.end + 0.22:
            active.append(voices[next_voice])
            next_voice += 1
        active = [voice for voice in active if voice.end >= word.start - 0.22]
        owner = speaker_at(word, active)
        sentence_end = parts and parts[-1].rstrip().endswith((".", "!", "?", "…"))
        too_long = length >= 700 or (length >= 280 and sentence_end)
        if parts and (owner != speaker or word.start - end > 1.4 or too_long):
            flush()
            parts = []
            length = 0
        if not parts:
            speaker, start, end = owner, word.start, word.end
        parts.append(word.text)
        length += len(word.text)
        end = max(end, word.end)
    flush()
    return turns


def compact_for_diarization(samples: np.ndarray, words: list[Word]):
    """Shorten only long silences; map each retained span to its original position."""
    edge = round(0.45 * SAMPLE_RATE)
    long_gap = 3 * SAMPLE_RATE
    first = max(0, round(words[0].start * SAMPLE_RATE) - edge)
    if first < long_gap:
        first = 0
    spans = []
    start = first
    for previous, following in zip(words, words[1:]):
        left = round(previous.end * SAMPLE_RATE) + edge
        right = round(following.start * SAMPLE_RATE) - edge
        if right - left > long_gap:
            spans.append((start, left))
            start = right
    end = round(words[-1].end * SAMPLE_RATE) + edge
    spans.append((start, len(samples) if len(samples) - end < long_gap else end))
    if spans == [(0, len(samples))]:
        return samples, [(0, 0, len(samples))]

    chunks = []
    mapping = []
    offset = 0
    for first, last in spans:
        chunk = samples[first:last]
        if chunk.size:
            chunks.append(chunk)
            mapping.append((offset, first, chunk.size))
            offset += chunk.size
    return np.concatenate(chunks), mapping


def original_voices(detected, mapping) -> list[Voice]:
    result = []
    span = 0
    for item in detected:
        start, end = round(item.start * SAMPLE_RATE), round(item.end * SAMPLE_RATE)
        while span < len(mapping) and mapping[span][0] + mapping[span][2] <= start:
            span += 1
        for index in range(span, len(mapping)):
            compact_start, source_start, length = mapping[index]
            if compact_start >= end:
                break
            left, right = max(start, compact_start), min(end, compact_start + length)
            if right > left:
                shift = source_start - compact_start
                result.append(Voice((left + shift) / SAMPLE_RATE, (right + shift) / SAMPLE_RATE, item.speaker))
    return sorted(result, key=lambda voice: voice.start)


class Transcriber:
    def __init__(self):
        models = Path(os.environ.get("MEETING_MODELS", "models"))
        device = os.environ.get("MEETING_ASR_DEVICE", "cpu")
        threads = int(os.environ.get("MEETING_CPU_THREADS", "4"))
        self.asr = WhisperModel(
            os.environ.get("MEETING_ASR_MODEL", "turbo"), device=device,
            compute_type="int8" if device == "cpu" else "float16", cpu_threads=threads,
        )
        config = sherpa_onnx.OfflineSpeakerDiarizationConfig(
            segmentation=sherpa_onnx.OfflineSpeakerSegmentationModelConfig(
                pyannote=sherpa_onnx.OfflineSpeakerSegmentationPyannoteModelConfig(
                    model=str(models / "sherpa-onnx-pyannote-segmentation-3-0" / "model.onnx"),
                    window_shift_ratio=0.1,
                ),
                num_threads=threads,
            ),
            embedding=sherpa_onnx.SpeakerEmbeddingExtractorConfig(
                model=str(models / "3dspeaker_speech_eres2net_base_sv_zh-cn_3dspeaker_16k.onnx"),
                num_threads=threads,
            ),
            clustering=sherpa_onnx.FastClusteringConfig(num_clusters=2),
            min_duration_on=0.15, min_duration_off=0.25,
        )
        if not config.validate():
            raise RuntimeError("Check the diarization model paths in MEETING_MODELS")
        self.diarizer = sherpa_onnx.OfflineSpeakerDiarization(config)

    def transcribe(self, source: BinaryIO) -> list[dict]:
        samples = read_audio(source)
        segments, _ = self.asr.transcribe(
            samples, language="ru", beam_size=5, word_timestamps=True,
            condition_on_previous_text=False, vad_filter=True,
            vad_parameters={"threshold": 0.35, "min_silence_duration_ms": 550,
                            "speech_pad_ms": 350},
            initial_prompt="Дословная запись разговора с повторами, словами «ну», «эм» и незавершёнными фразами.",
        )
        words = []
        for segment in segments:
            if segment.words:
                words.extend(Word(word.start, word.end, word.word) for word in segment.words)
            elif segment.text.strip():
                words.append(Word(segment.start, segment.end, segment.text))
        if not words:
            return []
        compacted, mapping = compact_for_diarization(samples, words)
        detected = self.diarizer.process(compacted).sort_by_start_time()
        voices = original_voices(detected, mapping)
        return dialogue(words, voices)
