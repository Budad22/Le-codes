import unittest
from unittest.mock import Mock

import numpy as np

from engine import (
    SAMPLE_RATE, Transcriber, Voice, VoiceProfile, Word, attach_punctuation, dialogue, review_spoken_fragments,
    review_voice_boundaries,
)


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


    def test_unassigned_word_inside_a_phrase_keeps_the_surrounding_speaker(self):
        words = [Word(0.5, 0.90, " Документы"), Word(1.08, 1.27, " передали"),
                 Word(1.44, 1.90, " сегодня.")]
        voices = [Voice(0.3, 0.84, 0), Voice(1.52, 2.1, 0)]
        turns = dialogue(words, voices)
        self.assertEqual(
            [(turn["speakerId"], turn["text"], turn["startMs"], turn["endMs"]) for turn in turns],
            [("0", "Документы передали сегодня.", 500, 1900)],
        )

    def test_unassigned_end_of_an_unfinished_phrase_keeps_the_speaker(self):
        words = [Word(0.5, 0.90, " Принесите"), Word(1.08, 1.35, " оригинал.")]
        voices = [Voice(0.3, 0.84, 0)]
        turns = dialogue(words, voices)
        self.assertEqual([(turn["speakerId"], turn["text"]) for turn in turns],
                         [("0", "Принесите оригинал.")])

    def test_unconfirmed_answer_stays_separate_from_the_question(self):
        words = [Word(0.5, 0.90, " Подтверждаете?"), Word(1.08, 1.27, " Да."),
                 Word(1.44, 1.90, " Продолжайте.")]
        voices = [Voice(0.3, 0.84, 0), Voice(1.52, 2.1, 0)]
        turns = dialogue(words, voices)
        self.assertEqual([turn.get("speakerId") for turn in turns], ["0", None, "0"])

    def test_unassigned_question_ending_after_a_preposition_keeps_the_speaker(self):
        words = [Word(0.5, 0.90, " Получили по"), Word(1.08, 1.40, " электронной"),
                 Word(1.40, 2.0, " почте?")]
        voices = [Voice(0.3, 0.84, 0)]
        turns = dialogue(words, voices)
        self.assertEqual([(turn["speakerId"], turn["text"]) for turn in turns],
                         [("0", "Получили по электронной почте?")])

    def test_an_overlapping_question_echoed_by_the_answer_stays_whole_and_separate(self):
        words = [Word(0.22, 1.0, " Пришло извещение."), Word(1.0, 1.18, " По"),
                 Word(1.18, 1.5, " почте"), Word(1.5, 1.88, " получили?"),
                 Word(2.02, 2.19, " По"), Word(2.19, 2.40, " почте"), Word(2.40, 2.7, " получил.")]
        voices = [Voice(0, 3.0, 0), Voice(1.15, 1.92, 1)]
        turns = dialogue(words, voices)
        self.assertEqual([(turn.get("speakerId"), turn["text"]) for turn in turns],
                         [("0", "Пришло извещение."), (None, "По почте получили?"), ("0", "По почте получил.")])

    def test_punctuation_stays_with_text_without_creating_an_unknown_speaker(self):
        turns = [
            {"text": "Подтверждаете?", "speakerId": "0"},
            {"text": "—"},
            {"text": "Да.", "speakerId": "1"},
        ]
        self.assertEqual(attach_punctuation(turns),
                         [turns[0], {"text": "— Да.", "speakerId": "1"}])

    def test_both_context_and_voice_are_needed_to_join_an_overlapping_fragment(self):
        turns = [
            {"text": "Продолжайте.", "speakerId": "1", "startMs": 0, "endMs": 1300},
            {"text": "Отправили по", "speakerId": "0", "startMs": 1700, "endMs": 2800},
            {"text": "почте в", "startMs": 2800, "endMs": 3700},
            {"text": "прошлую среду.", "speakerId": "0", "startMs": 3700, "endMs": 5100},
        ]
        voice = VoiceProfile(np.array([1.0, 0]), (170, 230))
        other = VoiceProfile(np.array([0.0, 1]), (130, 200))
        profiles = [other, voice, voice, voice]
        reviewed = review_spoken_fragments(turns, lambda index, edge: profiles[index])
        self.assertEqual(reviewed, [turns[0], {**turns[1], "endMs": 5100,
                                             "text": "Отправили по почте в прошлую среду."}])
        profiles[2] = other
        self.assertEqual(review_spoken_fragments(turns, lambda index, edge: profiles[index]), turns)
        profiles[2] = VoiceProfile(voice.embedding, (85, 115))
        self.assertEqual(review_spoken_fragments(turns, lambda index, edge: profiles[index]), turns)

    def test_sustained_overlapping_voice_leaves_the_word_unassigned(self):
        words = [Word(0.5, 0.90, " Документы"), Word(1.08, 1.27, " передали"),
                 Word(1.44, 1.90, " сегодня.")]
        voices = [Voice(0.3, 2.1, 0), Voice(0.96, 1.37, 1)]
        turns = dialogue(words, voices)
        self.assertEqual([turn.get("speakerId") for turn in turns], ["0", None, "0"])

    def test_short_word_between_matching_voices_completes_the_prepositional_phrase(self):
        words = [Word(0.5, 0.90, " Заходили в"), Word(1.08, 1.36, " квартиру"),
                 Word(1.44, 1.90, " сегодня?")]
        voices = [Voice(0.3, 2.1, 0), Voice(0.96, 1.37, 1)]
        turns = dialogue(words, voices)
        self.assertEqual([(turn["speakerId"], turn["text"]) for turn in turns],
                         [("0", "Заходили в квартиру сегодня?")])

    def test_short_negation_uses_voice_evidence_to_complete_its_phrase(self):
        turns = [
            {"text": "Секунду.", "speakerId": "0", "startMs": 0, "endMs": 900},
            {"text": "Не", "speakerId": "1", "startMs": 1200, "endMs": 1700},
            {"text": "возражаю.", "startMs": 1700, "endMs": 2150},
        ]
        profiles = [
            VoiceProfile(np.array([0.0, 1.0, 0.0]), (180, 220)),
            VoiceProfile(np.array([1.0, 0.0, 0.0]), (180, 220)),
            VoiceProfile(np.array([0.31, 0.24, 0.92]), (180, 220)),
        ]
        self.assertEqual(review_spoken_fragments(turns, lambda index, edge: profiles[index]),
                         [turns[0], {**turns[1], "text": "Не возражаю.", "endMs": 2150}])

    def test_unassigned_short_prefix_does_not_inherit_an_unrelated_sentence(self):
        words = [Word(0.5, 0.90, " Я не"), Word(1.03, 1.30, " возражаю."),
                 Word(1.65, 2.45, " Давайте по очереди."),
                 Word(2.7, 2.96, " Коллеги,"), Word(3.06, 3.65, " продолжайте.")]
        voices = [Voice(0.3, 0.8, 0), Voice(3.2, 3.9, 1)]
        turns = dialogue(words, voices)
        self.assertEqual([(turn.get("speakerId"), turn["text"]) for turn in turns],
                         [("0", "Я не возражаю."), (None, "Давайте по очереди."), ("1", "Коллеги, продолжайте.")])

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
