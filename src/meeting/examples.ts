import type { Analysis, Turn } from "../contracts/meeting-engine"
import type { Speaker } from "./dialogue"

type Example = {
  title: string
  lines: readonly [Speaker, string][]
  summary: string
  questions: readonly { at: [number, number]; text: string }[]
}

export const examples: readonly Example[] = [
  {
    title: "Финал или первая версия",
    lines: [
      [0, "Давай сверим, что показываем в пятницу."],
      [1, "Да, я соберу результаты в одном файле."],
      [0, "Финал в пятницу?"],
      [1, "В пятницу покажем первую версию."],
      [0, "Клиенту отправлю ссылку утром."],
      [1, "Ссылку пока оставим внутри команды."],
      [0, "Хорошо, добавлю это в заметки."],
      [1, "Спасибо. Созвонимся завтра."],
    ],
    summary: "Нужно уточнить, что будет готово в пятницу и кому отправить ссылку.",
    questions: [
      { at: [2, 3], text: "Что именно сдаём в пятницу?" },
      { at: [4, 5], text: "Кому отправляем ссылку?" },
    ],
  },
  {
    title: "Сроки уже уточнили",
    lines: [
      [0, "Мы сдаём финал в пятницу?"],
      [1, "Уточню: в пятницу черновик, финал в среду."],
    ],
    summary: "Черновик в пятницу, финал в среду.",
    questions: [],
  },
  {
    title: "Два разных результата",
    lines: [
      [0, "Финал презентации будет в пятницу."],
      [1, "Первую версию сайта покажем в пятницу."],
    ],
    summary: "Один срок для двух разных задач.",
    questions: [],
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
