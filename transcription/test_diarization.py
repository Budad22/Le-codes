import unittest

from engine import Voice, Word, dialogue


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


if __name__ == "__main__":
    unittest.main()
