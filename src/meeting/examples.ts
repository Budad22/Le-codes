import type { Analysis, Turn } from "../contracts/meeting-engine"

export const examples = [
  {
    title: "Финал или первая версия",
    lines: ["Финал в пятницу?", "В пятницу покажем первую версию."],
    summary: "В разговоре прозвучали два ожидания о результате в пятницу.",
    question: "Что именно сдаём в пятницу?",
  },
  {
    title: "Сроки уже уточнили",
    lines: ["Мы сдаём финал в пятницу?",
      "Уточню: в пятницу черновик, финал в среду."],
    summary: "Во второй реплике уточнили сроки: черновик в пятницу, финал в среду.",
  },
  {
    title: "Два разных результата",
    lines: ["Финал презентации будет в пятницу.", "Первую версию сайта покажем в пятницу."],
    summary: "У презентации и сайта один срок. Реплики относятся к разным задачам.",
  },
] as const

export function analyzeExample(turns: readonly [Turn, Turn], revision: number): Analysis | null {
  const example = examples.find(({ lines }) => lines.every((line, i) => line === turns[i].text))
  if (!example) return null
  const turnIds = [turns[0].id, turns[1].id] as const
  return {
    revision,
    summary: example.summary,
    summaryTurnIds: turnIds,
    questions: "question" in example ? [{ turnIds, topic: example.title, question: example.question }] : [],
  }
}
