import type { Analysis, Turn } from "../contracts/meeting-engine"
import type { Speaker } from "./dialogue"

type Example = {
  title: string
  speakers?: [string, string]
  lines: readonly [Speaker, string][]
  summary: string
  questions: readonly { at: [number, number]; text: string }[]
}

export const examples: readonly Example[] = [
  {
    title: "Учебное заседание",
    speakers: ["Судья", "Свидетель"],
    lines: [
      [0, "Исследуем запись с камеры подъезда."],
      [1, "Сначала я сказал, что посетитель вышел через дверь со двора."],
      [0, "Что вы увидели при повторном просмотре?"],
      [1, "При повторном просмотре мне показалось, что он вышел через главный вход."],
      [0, "Ранее вы указали 18:40. Это время события?"],
      [1, "На отметке записи я вижу 18:50."],
      [0, "Сверим время с оригиналом записи."],
      [1, "Я смогу уточнить это на следующем заседании."],
    ],
    summary: "Суд просмотрел запись. Показания о выходе посетителя различаются. Время события предстоит сверить с оригиналом.",
    questions: [
      { at: [1, 3], text: "Через какую дверь вышел посетитель?" },
      { at: [4, 5], text: "В какое время посетитель вышел?" },
    ],
  },
]

export function analyzeExample(turns: readonly Turn[], revision: number): Analysis | null {
  const example = examples.find(item => item.lines.length === turns.length
    && item.lines.every(([, line], i) => line === turns[i].text))
  if (!example) return null
  return {
    revision,
    summary: example.summary,
    summaryTurnIds: turns.map(turn => turn.id),
    questions: example.questions.map(question => ({
      turnIds: [turns[question.at[0]].id, turns[question.at[1]].id],
      topic: example.title,
      question: question.text,
    })),
  }
}
