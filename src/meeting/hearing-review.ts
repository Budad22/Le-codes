import type { Analysis, Turn } from "../contracts/meeting-engine"

const conclusion = /(?:постановил|определил|приобщить|удовлетворить|отказать|отложить|назначить|объявил перерыв)/iu
const evidence = /(?:представил|исследу|подписа|сообщил|показан|признал|подтвердил|доказательств|документ|запис[ьи])/iu
const uncertain = /(?:не помню|не уверен|не могу (?:сказать|вспомнить|подтвердить)|не удалось (?:установить|подтвердить)|(?:нужно|надо|предстоит) (?:проверить|уточнить|сверить)|возможно|показалось|оспарива|возража|противореч|не соглас)/iu
const ignored = new Set(["сегодня", "заседание", "утверждает", "сказал", "сообщил", "однако", "проверя", "просматрива", "который"])

const facts = [
  { type: "Время", pattern: /\b(?:[01]?\d|2[0-3]):[0-5]\d\b/gu, question: "Какое время подтверждает источник?",
    normalize: (value: string) => value.replace(/^0/u, "") },
  { type: "Дата", pattern: /\d{1,2}\.\d{1,2}\.\d{2,4}|\d{1,2}\s+(?:января|февраля|марта|апреля|мая|июня|июля|августа|сентября|октября|ноября|декабря)/giu,
    question: "Какая дата подтверждается документами?", normalize: (value: string) => value.toLowerCase().trim() },
  { type: "Сумма", pattern: /\d[\d ,.]* *руб(?:лей|ля|ль|\.)?/giu, question: "Какая сумма подтверждается расчётом?",
    normalize: (value: string) => String(parseFloat(value.replace(/ /g, "").replace(",", "."))) },
]

function excerpt(text: string, limit = 210) {
  const tidy = text.trim().replace(/\s+/g, " ")
  if (tidy.length <= limit) return tidy
  const head = tidy.slice(0, limit + 1)
  const boundary = head.lastIndexOf(" ")
  return tidy.slice(0, boundary > limit / 2 ? boundary : limit).trimEnd() + "…"
}

function terms(text: string) {
  return new Set((text.toLowerCase().match(/[а-яё]{5,}/gu) ?? [])
    .filter(word => !ignored.has(word))
    .map(word => word.replace(/ё/g, "е").slice(0, 5)))
}

function matchValues(text: string, { pattern, normalize }: (typeof facts)[number]) {
  return [...new Set(Array.from(text.matchAll(pattern), match => normalize(match[0])))]
}

export function analyzeHearingLocally(turns: readonly Turn[], revision: number): Analysis {
  const rows = turns.filter(turn => turn.text.trim()).map((turn, index) => ({
    turn, index, terms: terms(turn.text),
    score: conclusion.test(turn.text) ? 3 : evidence.test(turn.text) ? 2 : uncertain.test(turn.text) ? 1 : 0,
    values: facts.map(fact => matchValues(turn.text, fact)),
  }))
  const anchors = new Set([0, rows.length - 1])
  const ranked = rows.filter(row => !anchors.has(row.index)).sort((a, b) => b.score - a.score || a.index - b.index)
  for (const row of ranked.slice(0, 4)) anchors.add(row.index)
  const selected = rows.filter(row => anchors.has(row.index))
  const questions: Analysis["questions"][number][] = []
  const covered = new Set<string>()

  for (const [index, row] of rows.entries()) {
    if (questions.length === 6) break
    const neighbor = rows.slice(Math.max(0, index - 8), index).reverse().find(other =>
      !covered.has(other.turn.id) && [...row.terms].filter(term => other.terms.has(term)).length >= 2
      && row.values.some((values, type) => values.length === 1 && other.values[type].length === 1
        && values[0] !== other.values[type][0]))
    if (!neighbor || covered.has(row.turn.id)) continue
    const type = row.values.findIndex((values, i) => values.length === 1 && neighbor.values[i].length === 1
      && values[0] !== neighbor.values[i][0])
    questions.push({ turnIds: [neighbor.turn.id, row.turn.id], topic: facts[type].type, question: facts[type].question })
    covered.add(neighbor.turn.id)
    covered.add(row.turn.id)
  }

  for (const [index, row] of rows.entries()) {
    if (questions.length === 6) break
    if (covered.has(row.turn.id)) continue
    const statement = row.turn.text
    const unresolved = uncertain.test(statement)
    const unanswered = statement.trimEnd().endsWith("?")
      && (!rows[index + 1] || rows[index + 1].turn.text.trimEnd().endsWith("?"))
    if (!unresolved && !unanswered) continue
    const previous = rows[index - 1]
    const isContext = !!previous && ([...row.terms].some(term => previous.terms.has(term))
      || (previous.turn.text.trimEnd().endsWith("?") && previous.turn.speakerId !== row.turn.speakerId))
    const source = isContext ? previous : row
    const topic = "Уточнение"
    const question = unanswered ? excerpt(statement, 220)
      : source !== row && source.turn.text.trimEnd().endsWith("?") ? excerpt(source.turn.text, 220)
      : "Что может подтвердить реплику «" + excerpt(statement.replace(/[.!?]+$/u, ""), 155) + "»?"
    questions.push({ turnIds: source === row ? [row.turn.id] : [source.turn.id, row.turn.id], topic, question })
    covered.add(row.turn.id)
  }

  return {
    revision,
    summary: selected.map(row => excerpt(row.turn.text)).join("\n\n"),
    summaryTurnIds: selected.map(row => row.turn.id),
    questions,
  }
}
