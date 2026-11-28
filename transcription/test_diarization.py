import unittest
from unittest.mock import Mock

import numpy as np

from engine import SAMPLE_RATE, Transcriber, Voice, VoiceProfile, Word, dialogue, review_voice_boundaries


class SpeakerBoundaryTests(unittest.TestCase):
    def test_late_short_switch_does_not_split_a_word_from_its_phrase(self):
        words = [Word(0.5, 0.91, " либо"), Word(0.91, 1.29, " завтра.")]
        voices = [Voice(0.4, 0.96, 1), Voice(0.96, 1.3, 0)]
        self.assertEqual(
            [(turn["speakerId"], turn["text"]) for turn in dialogue(words, voices)],
            [("1", "либо завтра.")],
        )

    def test_short_answer_after_a_question_keeps_its_speaker(self):
        words = [Word(0.5, 0.91, " Завтра?"), Word(1.23, 1.53, " Да.")]
        voices = [Voice(0.4, 0.96, 1), Voice(1.26, 1.53, 0)]
        self.assertEqual(
            [(turn["speakerId"], turn["text"]) for turn in dialogue(words, voices)],
            [("1", "Завтра?"), ("0", "Да.")],
        )


    def test_short_island_inside_a_phrase_keeps_the_surrounding_speaker(self):
        words = [Word(1.0, 1.4, " Думаю"), Word(1.4, 1.91, " завтра,"),
                 Word(2.17, 2.36, " ну"), Word(2.36, 2.8, " или позже.")]
        voices = [Voice(0.4, 1.4, 1), Voice(1.4, 1.91, 0), Voice(1.91, 3.0, 1)]
        self.assertEqual(
            [(turn["speakerId"], turn["text"]) for turn in dialogue(words, voices)],
            [("1", "Думаю завтра, ну или позже.")],
        )

    def test_a_date_continuation_keeps_the_previous_voice_when_pitch_overlaps(self):
        turns = [
            {"text": "В деле выписка от", "speakerId": "0", "startMs": 0, "endMs": 2100},
            {"text": "9 августа.", "speakerId": "1", "startMs": 2100, "endMs": 3400},
        ]
        profiles = [
            VoiceProfile(np.array([1.0, 0]), (190, 260)),
            VoiceProfile(np.array([0.62, 0.785]), (169, 204)),
        ]
        self.assertEqual(review_voice_boundaries(turns, profiles.__getitem__)[1]["speakerId"], "0")

    def test_a_follow_up_question_is_separated_from_the_answer(self):
        turns = [
            {"text": "Рассмотрим документы.", "speakerId": "0", "startMs": 0, "endMs": 2100},
            {"text": "Ещё есть ходатайства?", "speakerId": "1", "startMs": 3000, "endMs": 5400},
            {"text": "Нет.", "speakerId": "1", "startMs": 6100, "endMs": 6900},
        ]
        profiles = [
            VoiceProfile(np.array([1.0, 0, 0]), (181, 263)),
            VoiceProfile(np.array([0.38, 0.925, 0]), (255, 281)),
            VoiceProfile(np.array([0.0, 0.0, 1.0]), (199, 244)),
        ]
        self.assertEqual([turn["speakerId"] for turn in review_voice_boundaries(turns, profiles.__getitem__)],
                         ["0", "0", "1"])
        profiles[2] = profiles[1]
        self.assertEqual([turn["speakerId"] for turn in review_voice_boundaries(turns, profiles.__getitem__)],
                         ["0", "1", "1"])

    def test_two_participant_limit_does_not_force_a_split_in_a_monologue(self):
        transcriber = Transcriber.__new__(Transcriber)
        transcriber.diarizer = Mock()
        transcriber.two_speaker_diarizer = Mock()
        samples = np.zeros(3 * SAMPLE_RATE)
        spans = [(0, 0, len(samples))]
        detected = transcriber.diarizer.process.return_value
        detected.sort_by_start_time.return_value = [Voice(0, 3, 0)]
        self.assertEqual(transcriber.detect_voices(samples, spans), [Voice(0, 3, 0)])
        transcriber.two_speaker_diarizer.process.assert_not_called()

        detected.sort_by_start_time.return_value = [Voice(0, 1, 0), Voice(1, 2, 1), Voice(2, 3, 2)]
        capped = transcriber.two_speaker_diarizer.process.return_value
        capped.sort_by_start_time.return_value = [Voice(0, 1, 0), Voice(1, 3, 1)]
        self.assertEqual(transcriber.detect_voices(samples, spans), [Voice(0, 1, 0), Voice(1, 3, 1)])


if __name__ == "__main__":
    unittest.main()
