import type { Analysis, Turn } from "../contracts/meeting-engine"
import type { Message, Question } from "./dialogue"

import { findOpenChoices, summarizeHearing } from "./hearing-summary"

export const hearingSummaryVersion = 5
const uncertain = /(?:не помню|не уверен|не могу (?:сказать|вспомнить|подтвердить)|не удалось (?:установить|подтвердить)|(?:нужно|надо|предстоит) (?:проверить|уточнить|сверить)|возможно|показалось|оспарива|возража|противореч|не соглас)/iu
const ignored = new Set(["сегодня", "заседание", "утверждает", "сказал", "сообщил", "однако", "проверя", "просматрива", "который"])

const facts = [
  { type: "Время", pattern: /\b(?:[01]?\d|2[0-3]):[0-5]\d\b/gu, question: "Какое время подтверждает источник?",
    normalize: (value: string) => value.replace(/^0/u, "") },
  { type: "Дата", pattern: /\d{1,2}\.\d{1,2}\.\d{2,4}|\d{1,2}\s+(?:января|февраля|марта|апреля|мая|июня|июля|августа|сентября|октября|ноября|декабря)/giu,
    question: "Какая дата подтверждается документами?", normalize: (value: string) => value.toLowerCase().trim() },
  { type: "Сумма", pattern: /\d[\d ,.]* *руб(?:лей|ля|ль|\.)?/giu, question: "Какая сумма подтверждается расчётом?",
    normalize: (value: string) => String(parseFloat(value.replace(/ /g, "").replace(",", "."))) },
  { type: "День", pattern: /(?<!\p{L})(?:понедельник|вторник|сред[ауые]|четверг|пятниц[ауые]|суббот[ауые]|воскресень[ея])(?!\p{L})/giu,
    question: "В какой день это произошло?", normalize: (value: string) => value.toLowerCase().slice(0, 4) },
]

const tentativeDay = /(?:не помню|не уверен|возможно|могу|смож[еу]|(?:день|дат[ау]) (?:подойд[её]т|удоб)|свобод[её]н|предлагаю|либо|или|если|оговорил|поправл)/iu

function comparableDay(first: Turn, second: Turn) {
  return ![first, second].some(turn => tentativeDay.test(turn.text) || turn.text.trimEnd().endsWith("?"))
}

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

export function reconcileReviewQuestions(
  analysis: Pick<Analysis, "questions">,
  next: readonly Message[],
  previous: readonly Question[],
  nextId: () => string,
): Question[] {
  const ids = new Set(next.map(item => item.id))
  const kept = previous.filter(question => !question.suggested)
  const seen = new Set<string>()
  const generated = analysis.questions.flatMap(question => {
    if (!Array.isArray(question?.turnIds) || (question.turnIds.length < 1 || question.turnIds.length > 2)
      || new Set(question.turnIds).size !== question.turnIds.length || !question.turnIds.every(id => ids.has(id))
      || typeof question.question !== "string" || !question.question.trim()) return []
    const text = question.question.trim()
    const key = JSON.stringify([question.turnIds, text])
    if (seen.has(key)) return []
    seen.add(key)
    const existing = previous.find(item => item.text === text
      && item.turnIds.length === question.turnIds.length && item.turnIds.every((id, index) => id === question.turnIds[index]))
    if (existing) return kept.includes(existing) ? [] : [existing]
    return [{ id: nextId(), text, turnIds: [...question.turnIds], suggested: true }]
  })
  const answered = previous.filter(item => item.suggested && (item.note || item.agreement || item.answer || item.resolved)
    && !generated.includes(item))
  return [...kept, ...generated, ...answered]
}

function reviewRows(turns: readonly Turn[]) {
  return turns.filter(turn => turn.text.trim()).map(turn => ({
    turn, terms: terms(turn.text), values: facts.map(fact => matchValues(turn.text, fact)),
  }))
}

function findConflicts(rows: ReturnType<typeof reviewRows>) {
  const conflicts: { text: string; ids: readonly string[] }[] = []
  const questions: Analysis["questions"][number][] = []
  const covered = new Set<string>()

  for (const [index, row] of rows.entries()) {
    if (questions.length === 6) break
    const neighbor = rows.slice(Math.max(0, index - 8), index).reverse().find(other =>
      !covered.has(other.turn.id) && [...row.terms].filter(term => other.terms.has(term)).length >= 2
      && row.values.some((values, type) => values.length === 1 && other.values[type].length === 1
        && values[0] !== other.values[type][0] && (facts[type].type !== "День" || comparableDay(other.turn, row.turn))))
    if (!neighbor || covered.has(row.turn.id)) continue
    const type = row.values.findIndex((values, i) => values.length === 1 && neighbor.values[i].length === 1
      && values[0] !== neighbor.values[i][0] && (facts[i].type !== "День" || comparableDay(neighbor.turn, row.turn)))
    const turnIds = [neighbor.turn.id, row.turn.id] as const
    const fact = facts[type]
    const values = [neighbor.turn, row.turn].map(turn => Array.from(turn.text.matchAll(fact.pattern))[0][0])
    const description = fact.type === "Время" ? "Время требует сверки."
      : fact.type === "Дата" || fact.type === "День" ? "Дата требует сверки." : "Сумма требует сверки."
    conflicts.push({ ids: turnIds, text: description + " В записи указаны " + values.join(" и ") + "." })
    const material = neighbor.turn.text + " " + row.turn.text
    const question = fact.type === "День" && /получ/iu.test(material) && /документ/iu.test(material)
      ? "В какой день были получены документы?" : fact.question
    questions.push({ turnIds, topic: fact.type, question })
    covered.add(neighbor.turn.id)
    covered.add(row.turn.id)
  }

  for (const [index, row] of rows.entries()) {
    if (questions.length === 6) break
    const previous = rows[index - 1]
    if (!previous || covered.has(row.turn.id) || covered.has(previous.turn.id)) continue
    if (!previous.turn.speakerId || !row.turn.speakerId || previous.turn.speakerId === row.turn.speakerId) continue
    const group = /(?:с|у)\s+(?:вас|нас|них)\s+(?:двоих|троих|четверых|всех)/iu.test(previous.turn.text)
    const single = /(?:с|у)\s+(?:него|неё|одного|одной)(?=[\s,.!?]|$)/iu.test(row.turn.text)
      && /только/iu.test(row.turn.text)
    if (!group || !single || !/аккаунт/iu.test(previous.turn.text + " " + row.turn.text)) continue
    const turnIds = [previous.turn.id, row.turn.id] as const
    questions.push({ turnIds, topic: "Аккаунты", question: "Чьи аккаунты учитывались в пополнениях?" })
    covered.add(previous.turn.id)
    covered.add(row.turn.id)
  }

  return { conflicts, questions, covered }
}

export function findLocalHearingDisagreements(turns: readonly Turn[]) {
  return findConflicts(reviewRows(turns)).questions.map(({ question, turnIds }) => ({
    text: question, turnIds: [...turnIds],
  }))
}

export function analyzeHearingLocally(turns: readonly Turn[], revision: number): Analysis {
  const rows = reviewRows(turns)
  const { conflicts, questions, covered } = findConflicts(rows)
  const choices = findOpenChoices(rows.map(row => row.turn))
  for (const { turnIds, question } of choices) {
    if (questions.length === 6) break
    if (turnIds.some(id => covered.has(id))) continue
    questions.push({ turnIds, topic: "Выбор", question })
    turnIds.forEach(id => covered.add(id))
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
    ...summarizeHearing(rows.map(row => row.turn), conflicts, choices),
    questions,
  }
}
