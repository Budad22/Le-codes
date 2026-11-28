// Inject the device's local model. The engine keeps transcript IDs and times under application control.
import { meetingContexts } from "./context.mjs"
import { acceptsProposal, extractSummary } from "./summary.mjs"
import { fitsTimeBound } from "./time-bounds.mjs"
import { nearbyContrasts } from "./nearby.mjs"
import { oppositeRequests } from "./opposite-requests.mjs"
import { seatingProblem } from "./capacity.mjs"
import config from "./instructions.json" with { type: "json" }

import questionTopics from "./question-topics.json" with { type: "json" }
const topicRules = questionTopics.map(([topic, pattern]) => [topic, new RegExp(pattern, "iu")])

function validateTurns(turns) {
  const ids = new Set()
  const speakers = new Set()
  for (const turn of turns) {
    if (turn.id == null || ids.has(turn.id) || typeof turn.text !== "string" || !turn.text.trim()) {
      throw new Error("Проверьте текст и идентификаторы реплик")
    }
    if (typeof turn.speakerId !== "string" || !turn.speakerId.trim()) {
      throw new Error("Укажите говорящего у каждой реплики")
    }
    ids.add(turn.id)
    speakers.add(turn.speakerId)
  }
  if (speakers.size > 2) throw new Error("Выберите разговор двух участников")
  return speakers.size
}

function decodeJson(output) {
  return JSON.parse(output.trim().replace(/^```(?:json)?\s*([\s\S]*?)\s*```$/i, "$1"))
}

function numbered(turns) {
  return turns.map((turn, index) => `${index + 1}. ${turn.speakerId}: ${turn.text}`).join("\n")
}

async function propose(snapshot, ask) {
  if (new Set(snapshot.map(t => t.speakerId)).size < 2) return []
  const transcript = numbered(snapshot)
  const format = '\nВерни один объект JSON: {"comparison":"краткое сопоставление","issues":[{"evidence":[1,2],"issue":"срок","explanation":"обе позиции","question":"что уточнить?"}]}.'
  const output = await ask(config.ledger + format, transcript, 1100, "Сопоставляю позиции участников")
  const { issues } = decodeJson(output)
  if (!Array.isArray(issues)) throw new Error("Модель вернула некорректный список расхождений")
  const candidates = []
  const seen = new Set()
  for (const item of issues) {
    if (!Array.isArray(item.evidence) || item.evidence.length !== 2 ||
        item.evidence.some(i => !Number.isInteger(i) || i < 1 || i > snapshot.length)) {
      continue
    }
    const [a, b] = [...item.evidence].sort((x, y) => x - y)
    const left = snapshot[a - 1]
    const right = snapshot[b - 1]
    if (left.speakerId === right.speakerId) continue
    if (!config.topics.includes(item.issue) ||
        typeof item.explanation !== "string" || !item.explanation.trim() ||
        typeof item.question !== "string" || !item.question.trim()) {
      throw new Error("Проверьте ответ модели по исходной расшифровке")
    }
    const topic = topicRules.find(([, pattern]) => pattern.test(item.question.trim()))?.[0] ?? item.issue
    const key = JSON.stringify([a, b, topic])
    if (seen.has(key)) continue
    seen.add(key)
    candidates.push({
      turnIds: [left.id, right.id],
      topic,
      explanation: item.explanation.trim(),
      question: item.question.trim(),
      evidence: [left, right],
    })
  }
  if (!candidates.length) {
    if (issues.length) throw new Error("Модель не указала ни одной допустимой пары реплик")
    return []
  }
  return candidates
}

async function selectIssues(snapshot, ask) {
  if (new Set(snapshot.map(t => t.speakerId)).size < 2) return []
  const result = decodeJson(await ask(config.selector, numbered(snapshot), 256, "Ищу расхождения", "select"))
  if (!Array.isArray(result.issues)) throw Error("Не удалось прочитать ответ модели")
  const cards = []
  for (const row of result.issues) {
    if (!Array.isArray(row) || row.length !== 3) continue
    const [a, b] = row.slice(0, 2).sort((x, y) => x - y)
    if (![a, b].every(n => Number.isInteger(n) && n >= 1 && n <= snapshot.length)) continue
    const left = snapshot[a - 1], right = snapshot[b - 1], topic = row[2]
    if (left.speakerId === right.speakerId || !config.topics.includes(topic)) continue
    if (topic === "срок" && fitsTimeBound(left.text, right.text)) continue
    if (cards.some(c => c.topic === topic && c.turnIds[0] === left.id && c.turnIds[1] === right.id)) continue
    const evidence = [left, right]
    cards.push({ topic, evidence, turnIds: [left.id, right.id],
      explanation: left.text + " / " + right.text, question: "Что уточнить по теме «" + topic + "»?" })
  }
  return cards
}

async function describe(card, ask) {
  const [left, right] = card.evidence
  const system = "Даны две реплики и тема расхождения. Выбери из каждой реплики короткий дословный фрагмент, " +
    "который передаёт позицию именно по этой теме. Сохрани отрицания и условия. " +
    "Задай один нейтральный уточняющий вопрос. Верни JSON с полями left, right, question."
  const text = "Тема: " + card.topic + "\n1. " + left.text + "\n2. " + right.text
  const output = await ask(system, text, 240, "Уточняю суть расхождения", "spans")
  let details
  try { details = decodeJson(output) } catch (error) {
    if (error instanceof SyntaxError) return card
    throw error
  }
  if (!details || typeof details !== "object") return card
  const literal = (part, source) => {
    const fragment = typeof part === "string" && part.trim()
    if (!fragment) return source
    // A leading pronoun and a negation alone do not say what was refused.
    const words = fragment.toLowerCase().match(/[\p{L}\p{N}]+/gu) ?? []
    if (!words.some(w => !["я", "мы", "вы", "ты", "он", "она", "они", "это", "то", "для", "вас",
      "нас", "и", "а", "но", "не", "ни", "уже", "вот", "что", "бы", "будет", "будут"].includes(w))) return source
    const start = source.indexOf(fragment)
    if (start < 0 || source.indexOf(fragment, start + 1) >= 0) return source
    const before = source.slice(0, start)
    // A short quote can reverse the claim even when it is a literal substring.
    // Keep the containing sentence when the omitted text qualifies the claim.
    const prefix = before.match(/[^.!?…]*$/u)[0]
    const suffix = source.slice(start + fragment.length).match(/^[^.!?…]*[.!?…]?/u)[0]
    const qualification = /(?:^|[^\p{L}])(?:вряд\s+ли|едва\s+ли|сомневаюсь|если|при\s+условии|нельзя|невозможно|никогда|не\s+(?:факт|уверен(?:а|ы)?|стоит|хочу|хотим|буду|будем|могу|можем|готов(?:а|ы)?|надо|планиру(?:ю|ем)|рекомендую|соглас(?:ен|на|ны)))(?=$|[^\p{L}])/iu
    if (qualification.test(prefix) || qualification.test(suffix)) return (prefix + fragment + suffix).trim()
    const qualifier = before.match(/(?:^|\s)((?:не более|не менее|не раньше|не позднее|только|кроме|без|не|ни|до|после|минимум|максимум)\s+)$/iu)
    return (qualifier?.[1] || "") + fragment
  }
  const a = literal(details.left, left.text), b = literal(details.right, right.text)
  const question = typeof details.question === "string" ? details.question.trim() : ""
  const numerals = text => text.match(/\d+(?:[.,:]\d+)*/gu)?.map(n => n.replaceAll(",", ".")) ?? []
  const sourceNumbers = new Set(numerals(left.text + " " + right.text))
  const supportedNumbers = numerals(question).every(n => sourceNumbers.has(n))
  return { ...card, explanation: left.speakerId + " — «" + a + "», " + right.speakerId + " — «" + b + "».",
    question: question && supportedNumbers ? question : card.question }
}

async function verify(snapshot, candidates, ask) {
  const transcript = numbered(snapshot)
  const numbers = new Map(snapshot.map((turn, index) => [turn.id, index + 1]))
  const descriptions = candidates.map((card, i) =>
    `${i + 1}. Реплики [${card.turnIds.map(id => numbers.get(id)).join(", ")}]: ${card.explanation}`)
  const instruction = config.verify + '\nФормат JSON: {"checks":[{"id":1,"reason":"основание","keep":true}]}'
  const content = transcript + "\nКарточки для проверки:\n" + descriptions.join("\n")
  const review = decodeJson(await ask(instruction, content, 950, "Проверяю карточки по расшифровке", "verify"))
  if (!Array.isArray(review.checks) || review.checks.length !== candidates.length ||
      new Set(review.checks.map(c => c.id)).size !== candidates.length ||
      !review.checks.every(c => Number.isInteger(c.id) && c.id >= 1 && c.id <= candidates.length && typeof c.keep === "boolean")) {
    throw new Error("Модель вернула неполную проверку карточек")
  }
  return review.checks.filter(c => c.keep).map(c => candidates[c.id - 1])
}

function spokenWords(text) {
  const normalized = text.toLowerCase().replaceAll("ё", "е")
    .replace(/(?<!\p{L})c(?=\s+[а-я])/gu, "с")
  return normalized.match(/[\p{L}\d]+/gu) ?? []
}

function echoesLaterDetail(card, history, closing) {
  // A bare repetition can agree with a detail introduced after the disputed terms.
  // Compare only later turns: repeating the other party's actual alternative can settle it.
  const detail = spokenWords(closing.text)
  if (detail.length < 2 || detail.length > 12 || !detail.every(t => t.length >= 3 || /^\d+$/u.test(t))) return false
  const source = new Set(card.evidence.flatMap(t => spokenWords(t.text)))
  if (detail.some(t => source.has(t))) return false
  const lastPosition = history.findLastIndex(t => card.turnIds.includes(t.id))
  return history.slice(lastPosition + 1).some(t => {
    if (t.speakerId === closing.speakerId) return false
    if (/(?:дава(?:й|йте)|предлагаю|компромисс|как насч[её]т|может[,\s]|остановимся|сойд[её]мся)/iu.test(t.text)) return false
    const previous = new Set(spokenWords(t.text))
    return detail.every(word => previous.has(word))
  })
}

async function earlierDisagreements(turns, candidates, ask) {
  const settled = []
  for (let i = 2; i < turns.length; i++) {
    const agreement = turns[i]
    const explicit = acceptsProposal(agreement.text)
    const echo = turns[i - 1]
    const echoed = spokenWords(echo.text).join(" ")
    const confirmsEcho = i >= 3 && /^(?:да|верно|точно|правильно)[.!…]*$/iu.test(agreement.text.trim()) &&
      echo.speakerId !== agreement.speakerId && echo.text.trimEnd().endsWith("?") &&
      turns[i - 2].speakerId === agreement.speakerId && echoed.length > 2 &&
      (" " + spokenWords(turns[i - 2].text).join(" ") + " ").includes(" " + echoed + " ")
    if (agreement.splitNegation || (!explicit && !confirmsEcho && (i !== turns.length - 1 || !candidates.length))) continue
    const history = []
    let size = 0
    for (let j = i - 1; j >= 0 && history.length < 14; j--) {
      size += turns[j].text.length + turns[j].speakerId.length + 12
      if (size > 3500) break
      history.unshift(turns[j])
    }
    if (new Set(history.map(turn => turn.speakerId)).size < 2) continue
    const positions = new Map(history.map((turn, index) => [turn.id, index + 1]))
    const proposals = candidates.filter(c => c.turnIds.every(id => positions.has(id)))
    if (explicit) proposals.push(...await selectIssues(history, ask))
    if (confirmsEcho && new Set(history.slice(0, -1).map(t => t.speakerId)).size === 2) {
      proposals.push(...await selectIssues(history.slice(0, -1), ask))
    }
    const checked = new Set()
    for (const card of proposals) {
      if (card.evidence.some(turn => turn.splitNegation)) continue
      if (!explicit && !confirmsEcho && echoesLaterDetail(card, history, agreement)) continue
      const key = JSON.stringify([card.topic, card.turnIds])
      if (checked.has(key)) continue
      checked.add(key)
      const prompt = numbered([...history, agreement]) + "\nТема: " + card.topic +
        "\nИсходные позиции: " + card.turnIds.map(id => positions.get(id)).join(", ") +
        ". Возможное согласование: " + (history.length + 1) + "."
      const answer = (await ask("Проверь три указанные реплики. Верни 1, только если первые две " +
        "выражают несовместимые позиции именно по названной теме и в последней собеседник явно " +
        "принимает вариант по этому же вопросу. Ответ «да» может подтвердить повтор названного варианта. " +
        "Согласие с другой суммой, датой или количеством по соседнему вопросу оставляет исходный спор открытым. " +
        "Обычное согласие без исходного спора, неуверенное " +
        "предположение и согласие на другой вопрос дают 0. Верни только цифру.",
      prompt, 4, "Сверяю, как участники договорились", "resolution")).trim()
      if (answer !== "0" && answer !== "1") throw Error("Не удалось проверить согласование")
      if (answer === "0") continue
      if (settled.some(old => old.topic === card.topic && old.turnIds[0] === card.turnIds[0] &&
          old.turnIds[1] === card.turnIds[1])) continue
      const described = await describe(card, ask)
      settled.push({ ...described, agreement })
    }
  }
  return settled
}

export async function analyze(turns, revision, complete, {
  selector = false, verifier = false, topicVerifier = false, nearby = false, compactVerifier = false,
  includeResolved = false, suggestPairs,
} = {}) {
  const snapshot = turns.map(turn => ({ ...turn }))
  if (validateTurns(snapshot) < 2) return { revision, candidates: [] }
  const ask = (system, content, maxTokens, stage, format) => complete([
    { role: "system", content: system }, { role: "user", content },
  ], { maxTokens, stage, format })
  async function report(checked) {
    const candidates = checked.map(card => {
      const shortage = seatingProblem(card)
      return shortage ? { ...card, ...shortage } : card
    })
    if (!includeResolved || !selector) return { revision, candidates }
    for (const request of oppositeRequests(snapshot)) {
      const index = candidates.findIndex(card => card.turnIds[0] === request.turnIds[0] &&
        card.turnIds[1] === request.turnIds[1] && card.topic === request.topic)
      if (index < 0) candidates.push(request)
      else candidates[index] = { ...candidates[index], ...request }
    }
    const resolved = await earlierDisagreements(snapshot, candidates, ask)
    const settled = new Set(resolved.map(c => JSON.stringify([c.topic, c.turnIds])))
    return { revision, candidates: candidates.filter(c => !settled.has(JSON.stringify([c.topic, c.turnIds]))), resolved }
  }
  const contexts = meetingContexts(snapshot, { compact: selector })
  const windows = contexts?.windows ?? [snapshot]
  const proposed = new Map()
  const order = new Map(snapshot.map((turn, index) => [turn.id, index]))
  for (const [i, window] of windows.entries()) {
    const progress = (system, content, limit, stage, format) => ask(system, content, limit,
      contexts ? `${stage} · ${i + 1}/${windows.length}` : stage, format)
    const proposals = selector ? await selectIssues(window, progress) : await propose(window, progress)
    if (nearby && (verifier || topicVerifier)) proposals.push(...nearbyContrasts(window, order))
    if (suggestPairs && topicVerifier) proposals.push(...suggestPairs(window, order, proposals))
    for (const card of proposals) {
      if (card.evidence.some(t => (t.original ?? t).splitNegation)) continue
      const key = JSON.stringify([card.turnIds, card.topic])
      if (!proposed.has(key)) proposed.set(key, card)
    }
  }
  const cards = []
  const pairDecisions = new Map()
  for (const card of proposed.values()) {
    if (verifier || topicVerifier) {
      const key = JSON.stringify(topicVerifier ? [card.turnIds, card.topic] : card.turnIds)
      if (!pairDecisions.has(key)) {
        const context = contexts?.verification(card, compactVerifier) ?? snapshot
        const indices = card.turnIds.map(id => context.findIndex(t => t.id === id) + 1)
        const prompt = numbered(context) + "\nПроверь реплики " + indices.join(" и ") + "."
        if (topicVerifier) {
          const answer = (await ask(config.topicVerifier, prompt + " Предложенная тема: " + card.topic + ".",
            4, "Проверяю тему по двум репликам", "topicPair")).trim()
          if (!/^[0-8]$/u.test(answer)) throw Error("Не удалось определить тему расхождения")
          pairDecisions.set(key, config.topics[Number(answer) - 1])
        } else {
          const answer = (await ask(config.pairVerifier, prompt, 4, "Проверяю совместимость реплик", "pair")).trim()
          if (answer !== "1" && answer !== "0") throw Error("Не удалось проверить совместимость реплик")
          pairDecisions.set(key, answer === "1")
        }
      }
      if (!pairDecisions.get(key)) continue
      if (topicVerifier) {
        card.topic = pairDecisions.get(key)
        if (card.topic === "срок" && fitsTimeBound(card.evidence[0].text, card.evidence[1].text)) continue
        if (cards.some(c => c.topic === card.topic && c.turnIds[0] === card.turnIds[0] && c.turnIds[1] === card.turnIds[1])) continue
        card.question = "Что уточнить по теме «" + card.topic + "»?"
      }
    }
    cards.push(card)
  }
  const confirmed = []
  if (selector && !contexts) {
    for (const card of cards) confirmed.push(await describe(card, ask))
    return report(confirmed)
  }
  for (let i = 0; i < cards.length;) {
    const group = contexts ? [cards[i]] : cards.slice(i, i + 5)
    const context = contexts?.verification(cards[i]) ?? snapshot
    confirmed.push(...await verify(context, group, ask))
    i += group.length
  }
  if (!contexts) return report(confirmed)
  const restored = new Map()
  for (const checked of confirmed) {
    const card = selector ? await describe(checked, ask) : checked
    const evidence = card.evidence.map(t => ({ ...t.original, text: t.text.trim() }))
    const turnIds = evidence.map(t => t.id)
    restored.set(JSON.stringify([turnIds, card.topic]), { ...card, evidence, turnIds })
  }
  return report([...restored.values()])
}

export function summarize(turns, revision, assessment) {
  validateTurns(turns)
  const report = extractSummary(turns, revision)
  if (assessment?.revision === revision) {
    const resolved = assessment.resolved ?? []
    report.decisions = report.decisions.filter(d => !resolved.some(card =>
      d.turnIds.includes(card.agreement.id) && card.turnIds.some(id => d.turnIds.includes(id))))
    for (const card of resolved) {
      const evidence = [...card.evidence, card.agreement]
      const topic = card.topic[0].toLocaleUpperCase("ru") + card.topic.slice(1)
      report.decisions.push({ text: topic + ". " + card.explanation + " Затем " + card.agreement.speakerId + ": «" + card.agreement.text + "»",
        turnIds: evidence.map(t => t.id), evidence })
    }
    for (const card of assessment.candidates) {
      report.open.push({ text: card.question, turnIds: card.turnIds, evidence: card.evidence })
    }
  }
  return report
}
