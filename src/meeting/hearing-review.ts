import type { Analysis, Turn } from "../contracts/meeting-engine"
import type { Message, Question } from "./dialogue"
import { dialogueForReview } from "./dialogue"

import { findOpenChoices, summarizeHearing } from "./hearing-summary"
import { expensePurpose, hasLaterAnswer, questionKind, topicWords } from "./later-answer"

export const hearingSummaryVersion = 7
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

function assertsDay(turn: Turn) {
  return !tentativeDay.test(turn.text) && !turn.text.trimEnd().endsWith("?")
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
  const turns = rows.map(row => row.turn)
  const conflicts: { text: string; ids: readonly string[] }[] = []
  const questions: Analysis["questions"][number][] = []
  const covered = new Set<string>()
  const earlierDays = new Map<string, (typeof rows)[number]>()
  const weekday = facts.find(fact => fact.type === "День")!

  for (const [index, row] of rows.entries()) {
    if (questions.length === 6) break
    const nearby = rows.slice(Math.max(0, index - 8), index).reverse()
    if (row.turn.speakerId && assertsDay(row.turn) && matchValues(row.turn.text, weekday).length === 1) {
      const event = [...terms(row.turn.text.replace(weekday.pattern, ""))].sort()
      if (event.length >= 2) {
        const key = JSON.stringify([row.turn.speakerId, event])
        const earlier = earlierDays.get(key)
        if (earlier && !nearby.includes(earlier)) nearby.push(earlier)
        earlierDays.set(key, row)
      }
    }
    if (covered.has(row.turn.id)) continue
    let type = -1
    const neighbor = nearby.find(other => {
      if (covered.has(other.turn.id) || [...row.terms].filter(term => other.terms.has(term)).length < 2) return false
      type = row.values.findIndex((values, i) => {
        if (values.length !== 1 || other.values[i].length !== 1 || values[0] === other.values[i][0]) return false
        if (facts[i].type === "День") return assertsDay(other.turn) && assertsDay(row.turn)
        if (facts[i].type !== "Сумма") return true
        const purpose = expensePurpose(row.turn.text)
        const otherPurpose = expensePurpose(other.turn.text)
        return !purpose || !otherPurpose || purpose === otherPurpose
      })
      return type >= 0
    })
    if (!neighbor) continue
    const turnIds = [neighbor.turn.id, row.turn.id] as const
    const fact = facts[type]
    const values = [neighbor.turn, row.turn].map(turn => Array.from(turn.text.matchAll(fact.pattern))[0][0])
    const description = fact.type === "Время" ? "Время требует сверки."
      : fact.type === "Дата" || fact.type === "День" ? "Дата требует сверки." : "Сумма требует сверки."
    const material = neighbor.turn.text + " " + row.turn.text
    const question = fact.type === "День" && /получ/iu.test(material) && /документ/iu.test(material)
      ? "В какой день были получены документы?" : fact.question
    covered.add(neighbor.turn.id)
    covered.add(row.turn.id)
    if (hasLaterAnswer(turns, turnIds, question)) continue
    conflicts.push({ ids: turnIds, text: description + " В записи указаны " + values.join(" и ") + "." })
    questions.push({ turnIds, topic: fact.type, question })
  }

  let groupClaim: (typeof rows)[number] | undefined
  for (const row of rows) {
    if (questions.length === 6) break
    if (covered.has(row.turn.id)) continue
    if (/(?:с|у)\s+(?:вас|нас|них)\s+(?:двоих|троих|четверых|всех)/iu.test(row.turn.text)) {
      groupClaim = row
      continue
    }
    if (!groupClaim?.turn.speakerId || !row.turn.speakerId || groupClaim.turn.speakerId === row.turn.speakerId) continue
    const single = /(?:с|у)\s+(?:него|неё|одного|одной)(?=[\s,.!?]|$)/iu.test(row.turn.text)
      && /только/iu.test(row.turn.text)
    if (!single || !/аккаунт/iu.test(groupClaim.turn.text + " " + row.turn.text)) continue
    const turnIds = [groupClaim.turn.id, row.turn.id] as const
    const question = "Чьи аккаунты учитывались в пополнениях?"
    if (!hasLaterAnswer(turns, turnIds, question)) questions.push({ turnIds, topic: "Аккаунты", question })
    covered.add(groupClaim.turn.id)
    covered.add(row.turn.id)
    groupClaim = undefined
  }

  // Match an information request with uncertainty about the same subject, even across a digression.
  const pending: number[] = []
  for (const [index, turn] of turns.entries()) {
    if (turn.text.includes("?")) {
      if (!covered.has(turn.id) && questionKind(turn.text)) pending.push(index)
      continue
    }
    if (!pending.length || questions.length >= 6 || covered.has(turn.id)) continue
    const vague = /по[-\s]разному|зависит|разные суммы|менял[аи]сь|не (?:знаю|знаем|помню|решили|скажу)|точн\p{L}* сумм\p{L}* нет/iu.test(turn.text)
    if (!vague) continue
    const words = topicWords(turn.text)
    const overlaps = (i: number) => [...topicWords(turns[i].text)].some(term => words.has(term))
    const eligible = pending.filter(i => turns[i].speakerId !== turn.speakerId || overlaps(i))
    const source = eligible.slice().reverse().find(overlaps) ?? eligible.find(i => i === index - 1)
      ?? (eligible.length === 1 && /^(?:всегда |каждый раз )?по[-\s]разному[.! ]*$/iu.test(turn.text.trim()) ? eligible[0] : undefined)
    if (source === undefined) continue
    const ask = turns[source]
    const kind = questionKind(ask.text)
    pending.splice(pending.indexOf(source), 1)
    const ids = [ask.id, turn.id] as const
    const topUp = kind === "amount" && /пополн|вносил|зачисл/iu.test(ask.text)
    const daily = /каждый день|ежедневн|в день/iu.test(ask.text)
    const question = topUp ? (daily ? "Как менялась сумма ежедневных пополнений?" : "Какими были суммы пополнений?") : ask.text.trim()
    covered.add(ask.id)
    covered.add(turn.id)
    if (!hasLaterAnswer(turns, ids, question)) questions.push({ turnIds: ids, question, topic: kind === "amount" ? "Сумма" : "Уточнение" })
  }

  return { conflicts, questions, covered }
}

function linkedEvidence(rows: ReturnType<typeof reviewRows>) {
  const { conflicts, questions, covered } = findConflicts(rows)
  const choices = findOpenChoices(rows.map(row => row.turn))
  for (const { turnIds, question } of choices) {
    if (questions.length === 6) break
    if (turnIds.some(id => covered.has(id))) continue
    questions.push({ turnIds, topic: "Выбор", question })
    turnIds.forEach(id => covered.add(id))
  }
  return { conflicts, questions, covered, choices }
}

export function linkedHearingQuestions(turns: readonly Turn[]) {
  return linkedEvidence(reviewRows(turns)).questions
}

export function refreshChatQuestions(messages: Message[], previous: Question[]) {
  const turns = dialogueForReview(messages)
  previous = previous.filter(item => !item.id.startsWith("analysis-") || item.note || item.answer || item.agreement || item.resolved ||
    !hasLaterAnswer(turns, item.turnIds, item.text))
  const evidence = linkedHearingQuestions(turns)
  const used = new Set(previous.map(question => question.id))
  let sequence = 0
  const questions = reconcileReviewQuestions({ questions: evidence }, messages, previous, () => {
    let id
    do { id = "linked-" + (++sequence) } while (used.has(id))
    return id
  })
  return [...questions, ...previous.filter(item => item.suggested && !item.id.startsWith("linked-") && !questions.includes(item)
    && !hasLaterAnswer(turns, item.turnIds, item.text))]
}

export function analyzeHearingLocally(turns: readonly Turn[], revision: number): Analysis {
  const rows = reviewRows(turns)
  const { conflicts, questions, covered, choices } = linkedEvidence(rows)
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
    const turnIds = source === row ? [row.turn.id] as const : [source.turn.id, row.turn.id] as const
    if (!hasLaterAnswer(turns, turnIds, question)) questions.push({ turnIds, topic, question })
    covered.add(row.turn.id)
  }

  return {
    revision,
    ...summarizeHearing(rows.map(row => row.turn), conflicts, choices),
    questions,
  }
}
