import { summarize } from "../../../../engine/expectations/meeting.mjs"

export function timestamp(ms) {
  const seconds = Math.floor(ms / 1000)
  return Math.floor(seconds / 60) + ":" + String(seconds % 60).padStart(2, "0")
}

export function meetingText(turns, revision, assessment) {
  const report = summarize(turns, revision, assessment)
  const lines = ["Расшифровка"]
  for (const turn of turns) {
    const time = turn.startMs != null ? timestamp(turn.startMs) + "–" + timestamp(turn.endMs) + " " : ""
    lines.push(`[${turn.id}] ${time}${turn.speakerId}: ${turn.text}`)
  }
  if (assessment?.revision === revision) {
    lines.push("", "Расхождения")
    if (!assessment.candidates.length) lines.push("Открытых расхождений не найдено.")
    for (const card of assessment.candidates) {
      const heading = card.topic ? card.topic[0].toLocaleUpperCase("ru") + card.topic.slice(1) + ". " : ""
      lines.push(`[${card.turnIds.join(", ")}] ${heading}${card.problem ? card.problem + " " : ""}${card.explanation}`, card.question)
    }
  }
  for (const [title,entries] of [["Ключевые реплики",report.summary], ["Явные согласования",report.decisions],
    ["Открытые вопросы",report.open]]) {
    if (entries.length) lines.push("",title,...entries.map(item => `[${item.turnIds.join(", ")}] ${item.text}`))
  }
  return lines.join("\n") + "\n"
}
