"""Audio decoding, verbatim ASR and word-to-speaker alignment."""
from dataclasses import dataclass
from functools import cached_property
from itertools import pairwise
from pathlib import Path
from typing import BinaryIO
import os
import re

import av
import numpy as np
import sherpa_onnx
from faster_whisper import WhisperModel
from faster_whisper.vad import VadOptions, get_speech_timestamps

SAMPLE_RATE = 16_000
MAX_SECONDS = 90 * 60
SPEECH_VAD = VadOptions(threshold=0.35, min_silence_duration_ms=550, speech_pad_ms=350)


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


AlignedWord = tuple[Word, int | None, list[Voice]]
SENTENCE_END = (".", "!", "?", "…")
UNFINISHED_CONNECTOR = re.compile(r"\b(?:а|в|во|до|за|и|из|к|на|не|о|об|от|по|под|при|с|со|у|что)$", re.I)
BACKCHANNELS = {"ага", "да", "нет", "угу", "эм"}


@dataclass(frozen=True)
class VoiceProfile:
    embedding: np.ndarray
    pitch: tuple[float, float] | None


def read_audio(source: BinaryIO) -> np.ndarray:
    resample = av.AudioResampler(format="fltp", layout="mono", rate=SAMPLE_RATE)
    chunks = []
    samples = 0

    def collect(frames):
        nonlocal samples
        for frame in frames:
            samples += frame.samples
            if samples > MAX_SECONDS * SAMPLE_RATE:
                raise AudioTooLong("Audio exceeds 90 minutes")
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


def continues_same_voice(word: Word, speaker: int, owner: int, candidates: list[Voice]) -> bool:
    # A short competing label that starts during a word is weaker than an
    # established voice already speaking at that word's start.
    if not any(voice.speaker == speaker and voice.start <= word.start
               and voice.end >= word.start + 0.035 and voice.end - voice.start >= 0.5
               for voice in candidates):
        return False
    competing = [voice for voice in candidates
                 if voice.speaker == owner and voice.start < word.end and voice.end > word.start]
    return bool(competing) and all(voice.start >= word.start + 0.035
                                  and voice.end - voice.start <= 0.4 for voice in competing)


def aligned_words(words: list[Word], voices: list[Voice]) -> list[AlignedWord]:
    aligned = []
    active = []
    next_voice = 0
    for word in words:
        if not word.text.strip():
            continue
        while next_voice < len(voices) and voices[next_voice].start <= word.end + 0.22:
            active.append(voices[next_voice])
            next_voice += 1
        active = [voice for voice in active if voice.end >= word.start - 0.22]
        aligned.append((word, speaker_at(word, active), active.copy()))
    return aligned


def closes_sentence(text: str) -> bool:
    return text.rstrip(" \t\r\n»”\"’')]}—–").endswith(SENTENCE_END)


def keep_echoed_question_together(aligned: list[AlignedWord], start: int, stop: int) -> bool:
    if start < 2 or stop + 1 >= len(aligned):
        return False
    opener, owner, active = aligned[start - 1]
    if (owner is None or not closes_sentence(aligned[start - 2][0].text)
            or not UNFINISHED_CONNECTOR.fullmatch(opener.text.strip())):
        return False
    last = aligned[stop - 1][0]
    following, following_owner, _ = aligned[stop]
    if (not last.text.rstrip().endswith("?") or following.start - last.end > 0.45
            or following_owner != owner or aligned[start][0].start - opener.end > 0.12):
        return False
    question = re.findall(r"\w+", (opener.text + " " + aligned[start][0].text).casefold())
    answer = re.findall(r"\w+", (following.text + " " + aligned[stop + 1][0].text).casefold())
    if len(question) < 2 or question[:2] != answer[:2]:
        return False
    # The preceding speaker can own the answer while the repeated question overlaps their voice.
    aligned[start - 1] = (opener, None, active)
    return True


def fill_short_speaker_gaps(aligned: list[AlignedWord]) -> None:
    """Recover unlabelled fragments inside a phrase without guessing across a change of voice."""
    max_word_gap = 0.22
    stop = 0
    while stop < len(aligned):
        start = stop
        first, owner, _ = aligned[start]
        stop += 1
        if owner is not None:
            continue
        last = first
        while stop < len(aligned):
            word, owner, _ = aligned[stop]
            if owner is not None or closes_sentence(last.text) or word.start - last.end > max_word_gap:
                break
            last = word
            stop += 1
        duration = last.end - first.start
        if stop - start > 3 or duration > 1.2:
            continue
        if keep_echoed_question_together(aligned, start, stop):
            continue

        left = right = None
        connector = False
        if start:
            previous, speaker, _ = aligned[start - 1]
            if first.start - previous.end <= max_word_gap and not closes_sentence(previous.text):
                left = speaker
                connector = bool(UNFINISHED_CONNECTOR.search(previous.text.rstrip()))
        if stop < len(aligned):
            following, speaker, _ = aligned[stop]
            gap = following.start - last.end
            if (gap <= max_word_gap and not closes_sentence(last.text)
                    or gap <= 0.35 and left is not None and left == speaker):
                right = speaker
        candidates = {left, right} - {None}
        if len(candidates) != 1:
            continue
        speaker = next(iter(candidates))
        both_sides = left == right
        if not both_sides and not (left is not None and connector) and duration > 0.7:
            continue

        # A single word between matching voices can complete an unfinished grammatical link.
        bridge_word = first.text.strip().casefold()
        linked_word = (both_sides and connector and stop - start == 1 and duration <= 0.45
                       and len(bridge_word) >= 3 and bridge_word.isalpha() and bridge_word not in BACKCHANNELS)
        # A sustained competing voice can be a real interruption, even between matching neighbours.
        min_overlap = min(0.12, max(0.03, duration * 0.5)) if both_sides else 0.035
        if not linked_word and any(voice.speaker != speaker and (not both_sides or voice.end - voice.start >= 0.4)
                                   and min(last.end, voice.end) - max(first.start, voice.start) >= min_overlap
                                   for index in range(start, stop) for voice in aligned[index][2]):
            continue
        for index in range(start, stop):
            word, _, active = aligned[index]
            aligned[index] = (word, speaker, active)


def is_short_island(aligned, index: int, speaker: int) -> bool:
    if not 0 < index < len(aligned) - 1:
        return False
    previous, previous_owner, before = aligned[index - 1]
    word, owner, current = aligned[index]
    following, following_owner, after = aligned[index + 1]
    if previous_owner != speaker or following_owner != speaker or following.start - word.end > 0.35:
        return False
    if word.end - word.start > 0.65 or closes_sentence(word.text):
        return False

    def overlaps(candidate, voices, wanted):
        return [voice for voice in voices
                if voice.speaker == wanted and voice.start < candidate.end and voice.end > candidate.start]

    # Require well-established speech on both sides of a brief competing label.
    competing = overlaps(word, current, owner)
    return (bool(competing) and all(voice.end - voice.start <= 0.65 for voice in competing)
            and all(any(voice.end - voice.start >= 0.7 for voice in overlaps(candidate, voices, speaker))
                    for candidate, voices in ((previous, before), (following, after))))


def dialogue(words: list[Word], voices: list[Voice]) -> list[dict]:
    turns = []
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

    aligned = aligned_words(words, voices)
    fill_short_speaker_gaps(aligned)
    for index, (word, owner, active) in enumerate(aligned):
        sentence_end = parts and parts[-1].rstrip().endswith((".", "!", "?", "…"))
        too_long = length >= 700 or (length >= 280 and sentence_end)
        gap = word.start - end
        if (speaker is not None and owner is not None and owner != speaker
                and parts and not parts[-1].rstrip().endswith((",", ";", ":", ".", "!", "?", "…"))
                and gap <= 0.12):
            if (continues_same_voice(word, speaker, owner, active)
                    or is_short_island(aligned, index, speaker)):
                owner = speaker
        if parts and (owner != speaker or gap > 1.4 or (sentence_end and gap > 0.24) or too_long):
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


def interrupted_speech_blocks(turns: list[dict]) -> int:
    blocks = set()
    block = 0
    for previous, current in pairwise(turns):
        gap = current["startMs"] - previous["endMs"]
        if gap > 3000:
            block += 1
        elif (gap <= 120 and previous.get("speakerId") and current.get("speakerId")
              and previous["speakerId"] != current["speakerId"]
              and not previous["text"].endswith((",", ";", ":", ".", "!", "?", "…"))):
            blocks.add(block)
    return len(blocks)


def speaker_pattern(turns: list[dict]):
    labels = {}
    return [(labels.setdefault(turn.get("speakerId"), len(labels)), turn["text"]) for turn in turns]


def attach_punctuation(turns: list[dict]) -> list[dict]:
    result = []
    pending = []
    for turn in turns:
        if not any(char.isalnum() for char in turn["text"]):
            pending.append(turn["text"])
            continue
        if pending:
            turn = {**turn, "text": " ".join([*pending, turn["text"]])}
            pending.clear()
        result.append(turn)
    if pending and result:
        last = result[-1]
        result[-1] = {**last, "text": " ".join([last["text"], *pending])}
    return result


def quiet_ranges(samples: np.ndarray, minimum: int) -> list[tuple[int, int]]:
    frame = SAMPLE_RATE // 100
    blocks = samples[:len(samples) // frame * frame].reshape(-1, frame)
    power = np.einsum("ij,ij->i", blocks, blocks) / frame
    boundaries = np.flatnonzero(np.diff(power < 0.0008 ** 2, prepend=False, append=False))
    return [(int(start) * frame, int(end) * frame)
            for start, end in zip(boundaries[::2], boundaries[1::2])
            if (end - start) * frame >= minimum]


def compact_for_diarization(samples: np.ndarray, words: list[Word], silence_edge=0.04):
    """Shorten long silences without changing the original timestamps."""
    edge = round(0.45 * SAMPLE_RATE)
    long_gap = 3 * SAMPLE_RATE
    exact_edge = round(silence_edge * SAMPLE_RATE)

    stretches = [(round(words[0].start * SAMPLE_RATE), round(words[0].end * SAMPLE_RATE))]
    for word in words[1:]:
        start, end = round(word.start * SAMPLE_RATE), round(word.end * SAMPLE_RATE)
        previous_start, previous_end = stretches[-1]
        if start - previous_end > long_gap + 2 * edge:
            stretches.append((start, end))
        else:
            stretches[-1] = previous_start, max(previous_end, end)

    gaps = [(0, stretches[0][0])]
    gaps.extend((left[1], right[0]) for left, right in zip(stretches, stretches[1:]))
    gaps.append((stretches[-1][1], len(samples)))
    if not any(right - left > long_gap for left, right in gaps):
        return samples, [(0, 0, len(samples))]

    # Word boundaries are estimated. Refine a cut only when the waveform confirms deep silence.
    quiet = iter(quiet_ranges(samples, long_gap))
    candidate = next(quiet, None)
    timestamp_slack = round(0.7 * SAMPLE_RATE)
    spans = []
    start = 0
    for left, right in gaps:
        if right - left <= long_gap:
            continue
        while candidate and candidate[1] < right - timestamp_slack:
            candidate = next(quiet, None)
        precise = candidate and abs(candidate[0] - left) <= timestamp_slack and abs(candidate[1] - right) <= timestamp_slack
        if precise:
            cut_start, cut_end = candidate[0] + exact_edge, candidate[1] - exact_edge
        else:
            cut_start, cut_end = left + edge, right - edge
        if left == 0:
            cut_start = 0
        if right == len(samples):
            cut_end = right
        if cut_start > start:
            spans.append((start, cut_start))
        start = cut_end
    if start < len(samples):
        spans.append((start, len(samples)))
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


def speaker_embedding(samples: np.ndarray, extractor) -> np.ndarray:
    stream = extractor.create_stream()
    stream.accept_waveform(SAMPLE_RATE, samples)
    stream.input_finished()
    vector = np.asarray(extractor.compute(stream), dtype=np.float32)
    norm = np.linalg.norm(vector)
    return vector / norm if norm > 0 else vector


def pitch_band(samples: np.ndarray) -> tuple[float, float] | None:
    frame = SAMPLE_RATE // 20
    step = max(SAMPLE_RATE // 50, len(samples) // 96)
    voiced = []
    for start in range(0, len(samples) - frame, step):
        signal = samples[start:start + frame] - samples[start:start + frame].mean()
        if signal.std() < 0.001:
            continue
        ac = np.correlate(signal, signal, "full")[frame - 1:]
        ac /= ac[0]
        peaks = np.flatnonzero((ac[49:321] > ac[48:320]) & (ac[49:321] >= ac[50:322])) + 49
        if not len(peaks) or ac[peaks].max() < 0.36:
            continue
        lag = peaks[ac[peaks] >= 0.9 * ac[peaks].max()][0]
        voiced.append(SAMPLE_RATE / lag)
    if len(voiced) < 4:
        return None
    low, high = np.percentile(voiced, [25, 75])
    return float(low), float(high)


def compatible_pitch(first: VoiceProfile, second: VoiceProfile) -> bool:
    if first.pitch is None or second.pitch is None:
        return False
    return first.pitch[0] <= 1.1 * second.pitch[1] and second.pitch[0] <= 1.1 * first.pitch[1]


def review_voice_boundaries(turns: list[dict], profile) -> list[dict]:
    reviewed = turns.copy()
    for index in range(1, len(turns)):
        previous, current = reviewed[index - 1], turns[index]
        speaker = previous.get("speakerId")
        if speaker is None or current.get("speakerId") in (None, speaker):
            continue
        gap = current["startMs"] - previous["endMs"]
        follows_date = (gap <= 380 and re.search(r"\b(?:от|до|за|по)\s*$", previous["text"], re.I)
                        and re.match(r"^[«\s]*\d{1,4}\b", current["text"]))
        following = turns[index + 1] if index + 1 < len(turns) else None
        follows_question = (
            following and following.get("speakerId") == current["speakerId"] and gap <= 1400
            and following["startMs"] - current["endMs"] <= 1300 and current["text"].endswith("?")
            and re.match(r"^(?:а\s+)?(?:есть\s+ли\s+)?ещ[её]\b", current["text"], re.I)
        )
        if not (follows_date or follows_question):
            continue
        before, now = profile(index - 1), profile(index)
        if before is None or now is None or not compatible_pitch(before, now):
            continue
        similarity = before.embedding @ now.embedding
        # A date can finish a phrase without a pause. A rising follow-up question
        # needs contrast with the voice that answers it before changing its label.
        if follows_date and similarity >= 0.5:
            reviewed[index] = {**current, "speakerId": speaker}
        elif follows_question and similarity >= 0.3:
            answer = profile(index + 1)
            if answer is not None and similarity - now.embedding @ answer.embedding >= 0.24:
                reviewed[index] = {**current, "speakerId": speaker}
    return reviewed


def review_spoken_fragments(turns: list[dict], profile) -> list[dict]:
    """Use short voice samples to resolve remaining fragments of a clearly connected phrase."""
    reviewed = turns.copy()
    join_previous = set()
    for index, current in enumerate(turns):
        duration = current["endMs"] - current["startMs"]
        if current.get("speakerId") is not None or not 300 <= duration <= 1200:
            continue
        word_count = len(re.findall(r"\w+", current["text"]))
        if not 1 <= word_count <= 3:
            continue
        references = []
        if index:
            previous = turns[index - 1]
            if (previous.get("speakerId") is not None and not closes_sentence(previous["text"])
                    and current["startMs"] - previous["endMs"] <= 180):
                references.append(index - 1)
        if index + 1 < len(turns):
            following = turns[index + 1]
            if (following.get("speakerId") is not None and not closes_sentence(current["text"])
                    and following["startMs"] - current["endMs"] <= 180):
                references.append(index + 1)
        speakers = {turns[ref]["speakerId"] for ref in references}
        if len(speakers) != 1:
            continue
        speaker = next(iter(speakers))
        sample = profile(index, "start")
        if sample is None:
            continue
        neighbours = [profile(ref, "end" if ref < index else "start") for ref in references]
        if not all(voice is not None and compatible_pitch(sample, voice) for voice in neighbours):
            continue
        # A lone connector and its very next word give a stronger cue than timing alone.
        completes_connector = (word_count == 1 and references == [index - 1] and not current["text"].endswith("?")
                               and current["startMs"] - turns[index - 1]["endMs"] <= 80
                               and UNFINISHED_CONNECTOR.fullmatch(turns[index - 1]["text"].strip()))
        min_similarity = 0.30 if duration < 650 else 0.39
        min_margin = 0.075
        if completes_connector:
            min_similarity, min_margin = 0.29, 0.05
        match = min(sample.embedding @ voice.embedding for voice in neighbours)
        if match < min_similarity:
            continue
        rivals = [profile(ref, "end" if ref < index else "start")
                  for ref in range(max(0, index - 8), min(len(turns), index + 9))
                  if turns[ref].get("speakerId") not in (None, speaker)]
        alternatives = [sample.embedding @ voice.embedding for voice in rivals if voice is not None]
        if not alternatives or match - max(alternatives) < min_margin:
            continue
        reviewed[index] = {**current, "speakerId": speaker}
        join_previous.update(max(index, ref) for ref in references)

    combined = []
    for index, turn in enumerate(reviewed):
        if index in join_previous and len(combined[-1]["text"]) + len(turn["text"]) < 700:
            previous = combined[-1]
            combined[-1] = {**previous, "text": previous["text"] + " " + turn["text"],
                            "endMs": max(previous["endMs"], turn["endMs"])}
        else:
            combined.append(turn)
    return combined


def turn_voice_profiles(samples: np.ndarray, turns: list[dict], get_extractor):
    profiles = {}

    def profile(index, edge=None):
        key = (index, edge)
        if key not in profiles:
            turn = turns[index]
            begin = max(0, round(turn["startMs"] * SAMPLE_RATE / 1000))
            end = min(len(samples), round(turn["endMs"] * SAMPLE_RATE / 1000))
            length = min(end - begin, (2 if edge else 8) * SAMPLE_RATE)
            minimum = 0.3 if edge else 0.65
            if length < minimum * SAMPLE_RATE:
                profiles[key] = None
            else:
                first = end - length if edge == "end" else begin
                if edge is None:
                    first = (begin + end - length) // 2
                clip = samples[first:first + length]
                profiles[key] = VoiceProfile(speaker_embedding(clip, get_extractor()), pitch_band(clip))
        return profiles[key]

    return profile


def separated_speech(samples: np.ndarray, extractor) -> list[Voice]:
    """Recover clear speaker splits when the diarizer has reported one voice."""
    options = VadOptions(threshold=0.35, min_silence_duration_ms=240, speech_pad_ms=50)
    regions = [(span["start"], span["end"]) for span in get_speech_timestamps(samples, options)
               if span["end"] - span["start"] >= 0.7 * SAMPLE_RATE]
    if len(regions) < 2:
        return []

    def fingerprint(index):
        first, last = regions[index]
        length = min(last - first, 6 * SAMPLE_RATE)
        start = (first + last - length) // 2
        return speaker_embedding(samples[start:start + length], extractor)

    # Sample across the recording first so a long monologue need not embed every phrase.
    indices = np.linspace(0, len(regions) - 1, min(48, len(regions)), dtype=int)
    profiles = {index: fingerprint(index) for index in indices}
    anchors = np.stack([profiles[index] for index in indices])
    if not np.all(np.isfinite(anchors)) or np.any(np.linalg.norm(anchors, axis=1) == 0):
        return []
    similarity = anchors @ anchors.T
    np.fill_diagonal(similarity, 1)
    left, right = np.unravel_index(similarity.argmin(), similarity.shape)
    if similarity[left, right] > 0.5:
        return []
    centers = anchors[[left, right]]
    # Keep ambiguous matches out of the speaker centers.
    scores = anchors @ centers.T
    for speaker in range(2):
        strong = (scores[:, speaker] >= 0.4) & (scores[:, speaker] - scores[:, 1 - speaker] >= 0.12)
        center = anchors[strong].mean(axis=0)
        centers[speaker] = center / np.linalg.norm(center)

    voices = []
    for index, (first, last) in enumerate(regions):
        vector = profiles[index] if index in profiles else fingerprint(index)
        scores = centers @ vector
        speaker = int(scores.argmax())
        if scores[speaker] < 0.4 or scores[speaker] - scores[1 - speaker] < 0.12:
            continue
        before = first - round(0.36 * SAMPLE_RATE)
        after = last + round(0.18 * SAMPLE_RATE)
        if index > 0:
            before = max(before, (regions[index - 1][1] + first) // 2)
        if index + 1 < len(regions):
            after = min(after, (last + regions[index + 1][0]) // 2)
        voices.append(Voice(max(0, before) / SAMPLE_RATE, min(len(samples), after) / SAMPLE_RATE, speaker))
    return voices if len({voice.speaker for voice in voices}) == 2 else []


def recognition_blocks(samples: np.ndarray) -> list[tuple[int, int]]:
    """Separate speech across long silences before word alignment."""
    blocks: list[tuple[int, int]] = []
    for span in get_speech_timestamps(samples, SPEECH_VAD):
        start, end = span["start"], span["end"]
        if blocks and start - blocks[-1][1] <= 3 * SAMPLE_RATE:
            blocks[-1] = blocks[-1][0], end
        else:
            blocks.append((start, end))
    return blocks


class Transcriber:
    def __init__(self):
        models = Path(os.environ.get("MEETING_MODELS", "models"))
        device = os.environ.get("MEETING_ASR_DEVICE", "cpu")
        threads = int(os.environ.get("MEETING_CPU_THREADS", "4"))
        self.asr = WhisperModel(
            os.environ.get("MEETING_ASR_MODEL", "turbo"), device=device,
            compute_type="int8" if device == "cpu" else "float16", cpu_threads=threads,
        )
        self.embedding_config = sherpa_onnx.SpeakerEmbeddingExtractorConfig(
            model=str(models / "3dspeaker_speech_eres2net_base_sv_zh-cn_3dspeaker_16k.onnx"),
            num_threads=threads,
        )
        self.segmentation_config = sherpa_onnx.OfflineSpeakerSegmentationModelConfig(
            pyannote=sherpa_onnx.OfflineSpeakerSegmentationPyannoteModelConfig(
                model=str(models / "sherpa-onnx-pyannote-segmentation-3-0" / "model.onnx"),
                window_shift_ratio=0.1,
            ),
            num_threads=threads,
        )
        self.diarizer = self.make_diarizer(-1)

    def make_diarizer(self, speaker_count):
        config = sherpa_onnx.OfflineSpeakerDiarizationConfig(
            segmentation=self.segmentation_config,
            embedding=self.embedding_config,
            clustering=sherpa_onnx.FastClusteringConfig(num_clusters=speaker_count, threshold=0.5),
            min_duration_on=0.15, min_duration_off=0.25,
        )
        if not config.validate():
            raise RuntimeError("Check the diarization model paths in MEETING_MODELS")
        return sherpa_onnx.OfflineSpeakerDiarization(config)

    @cached_property
    def two_speaker_diarizer(self):
        return self.make_diarizer(2)

    @cached_property
    def embeddings(self):
        return sherpa_onnx.SpeakerEmbeddingExtractor(self.embedding_config)

    def recognize(self, samples: np.ndarray) -> list[Word]:
        blocks = recognition_blocks(samples)
        if not blocks:
            return []
        # Keep the existing continuous decoder for ordinary conversations.
        use_vad = len(blocks) == 1
        if use_vad:
            windows = [(0, len(samples))]
        else:
            pad = round(0.2 * SAMPLE_RATE)
            windows = [(max(0, start - pad), min(len(samples), end + pad)) for start, end in blocks]

        words = []
        for start, end in windows:
            segments, _ = self.asr.transcribe(
                samples[start:end], language="ru", beam_size=5, word_timestamps=True,
                condition_on_previous_text=False, vad_filter=use_vad, vad_parameters=SPEECH_VAD,
                initial_prompt="Дословная запись разговора с повторами, словами «ну», «эм» и незавершёнными фразами.",
            )
            offset = start / SAMPLE_RATE
            for segment in segments:
                if segment.words:
                    words.extend(Word(word.start + offset, word.end + offset, word.word) for word in segment.words)
                elif segment.text.strip():
                    words.append(Word(segment.start + offset, segment.end + offset, segment.text))
        return words

    def detect_voices(self, samples, mapping):
        segments = self.diarizer.process(samples).sort_by_start_time()
        # The meeting has two participant slots. Only constrain the model after
        # it has detected more than two voices, so a monologue can remain one.
        if len({segment.speaker for segment in segments}) > 2:
            segments = self.two_speaker_diarizer.process(samples).sort_by_start_time()
        return original_voices(segments, mapping)

    def diarized_dialogue(self, samples: np.ndarray, words: list[Word]) -> list[dict]:
        compacted, mapping = compact_for_diarization(samples, words)
        voices = self.detect_voices(compacted, mapping)
        established = {voice.speaker for voice in voices if voice.end - voice.start >= 0.85}
        if len(established) < 2:
            voices = separated_speech(samples, self.embeddings) or voices
        turns = dialogue(words, voices)
        if len(mapping) <= 1 or interrupted_speech_blocks(turns) < 2:
            return turns

        # Forced clustering can split continuous phrases when compacted clips are
        # too close. Trust a different boundary only if both wider margins agree.
        alternatives = []
        for edge in (0.12, 0.22):
            audio, spans = compact_for_diarization(samples, words, silence_edge=edge)
            alternative = dialogue(words, self.detect_voices(audio, spans))
            speakers = {turn.get("speakerId") for turn in alternative}
            if len(speakers) != 2 or None in speakers or interrupted_speech_blocks(alternative):
                return turns
            alternatives.append(alternative)
        return alternatives[0] if speaker_pattern(alternatives[0]) == speaker_pattern(alternatives[1]) else turns

    def transcribe(self, source: BinaryIO) -> list[dict]:
        samples = read_audio(source)
        words = self.recognize(samples)
        if not words:
            return []
        turns = self.diarized_dialogue(samples, words)
        profile = turn_voice_profiles(samples, turns, lambda: self.embeddings)
        reviewed = review_voice_boundaries(turns, profile)
        return attach_punctuation(review_spoken_fragments(reviewed, profile))
