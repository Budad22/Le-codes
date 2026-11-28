import { summarize } from "../../../../engine/expectations/meeting.mjs"
import { extractHearingSummary } from "../../../../engine/hearing/analysis.mjs"

export function timestamp(ms) {
  const seconds = Math.floor(ms / 1000)
  return Math.floor(seconds / 60) + ":" + String(seconds % 60).padStart(2, "0")
}

export function meetingText(turns, revision, assessment, hearingSummary) {
  const review = Array.isArray(assessment?.questions)
  const legacy = assessment && !review ? summarize(turns, revision, assessment) : undefined
  const report = hearingSummary?.revision === revision ? hearingSummary :
    legacy ?? (turns.length ? extractHearingSummary(turns, revision) : { summary: [] })
  const lines = ["Расшифровка заседания"]
  function turnLine(turn) {
    const time = turn.startMs != null ? timestamp(turn.startMs) + "–" + timestamp(turn.endMs) + " " : ""
    return `[${turn.id}] ${time}${turn.speakerId}: ${turn.text}`
  }
  lines.push(...turns.map(turnLine))
  if (assessment?.revision === revision) {
    if (review) {
      lines.push("", "Вопросы по заседанию")
      if (!assessment.questions.length) lines.push("Вопросов для уточнения нет.")
      for (const item of assessment.questions) {
        lines.push("", ...item.evidence.map(turnLine))
        if (item.addressees?.length) lines.push("Кому: " + item.addressees.join(", "))
        lines.push(item.question, item.closed ? "Вопрос закрыт" : "Вопрос открыт")
      }
    } else {
      lines.push("", "Расхождения")
      if (!assessment.candidates.length) lines.push("Открытых расхождений не найдено.")
      for (const card of assessment.candidates) {
        const heading = card.topic ? card.topic[0].toLocaleUpperCase("ru") + card.topic.slice(1) + ". " : ""
        lines.push(`[${card.turnIds.join(", ")}] ${heading}${card.problem ? card.problem + " " : ""}${card.explanation}`, card.question)
      }
    }
  }
  for (const [title, entries] of [["Краткое изложение заседания", report.summary],
    ["Явные согласования", legacy?.decisions], ["Открытые вопросы", legacy?.open]]) {
    if (entries?.length) lines.push("", title, ...entries.map(item => `[${item.turnIds.join(", ")}] ${item.text}`))
  }
  return lines.join("\n") + "\n"
}
