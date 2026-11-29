import type { Turn } from "../contracts/meeting-engine"
import { hasLaterAnswer } from "./later-answer.ts"

type Point = { text: string; ids: readonly string[] }
type Section = "Обсуждение" | "Решения" | "Что уточнить"
type Rule = readonly [pattern: RegExp, rewrite: string]

const decisions: readonly Rule[] = [
  [/^(?:суд\s+)?отказал(?:а)?\s+в\s+(.+)$/iu, "Отказано в $1"],
  [/^(?:суд\s+)?удовлетворил(?:а)?\s+(.+)$/iu, "Удовлетворено $1"],
  [/^(?:суд\s+)?объявил(?:а)?\s+перерыв(.*)$/iu, "Объявлен перерыв$1"],
  [/^(?:суд\s+)?(?:назначил|назначили)\s+(.+)$/iu, "Назначили $1"],
  [/^(?:суд\s+)?(?:отложил|отложили|перен[её]с|перенесли)\s+(.+)$/iu, "Перенесли $1"],
  [/^(?:суд\s+)?приобщил(?:и)?\s+(.+)$/iu, "Приобщили $1"],
  [/^(?:суд\s+)?(?:постановил|определил|решил|решили|решено)\s*[:—-]?\s+(.+)$/iu, "$1"],
  [/^(?:мы\s+)?(?:договорились|согласовали)\s*[:—-]?\s+(.+)$/iu, "Согласовали $1"],
]

const discussion: readonly Rule[] = [
  [/^(?:далее\s+)?(?:прикладывается|прилагается)\s+(.+)$/iu, "К материалам прилагается $1"],
  [/^(?:также\s+)?участникам(?:\s+процесса)?\s+разъясня(?:ю|ют|ется),?\s+что\s+(.+)$/iu, "Участникам разъяснили, что $1"],
  [/^(?:суд\s+)?(?:исследуем|исследовали|исследовал|исследует)\s+(.+)$/iu, "Изучили $1"],
  [/^(?:суд\s+)?(?:рассматриваем|рассмотрели|рассмотрел|рассматривает)\s+(.+)$/iu, "Рассматривали $1"],
  [/^(?:я\s+)?прошу\s+(.+)$/iu, "Заявлена просьба $1"],
  [/^(?:я\s+)?(?:представил[аи]?|передал[аи]?)\s+(.+)$/iu, "Сообщили о передаче $1"],
  [/^по\s+((?:журнал|квитанц|выписк|протокол|договор|накладн|запис)[^.!?]{0,70})$/iu, "Данные привели по $1"],
  [/^(?:представитель|истец|ответчик|свидетель)\s+(?:пояснил[а]?|сообщил[а]?|подтвердил[а]?)\s*,?\s*что\s+(.+)$/iu, "Сообщалось, что $1"],
]

const followUps: readonly Rule[] = [
  [/^(?:(?:нам|сторонам)\s+)?(?:нужно|необходимо|надо|предстоит)\s+(.+)$/iu, "$1"],
  [/^(?:мы\s+)?сверим\s+(.+)$/iu, "Сверить $1"],
  [/^(?:я\s+)?уточню\s+(.+)$/iu, "Уточнить $1"],
]

const qualifiedDecision = /\?|(?:^|[\s,])(?:если|но|якобы|пока не|при условии|планиру[ею]т?|не уверен[а]?|возможно)(?=[\s,.]|$)/iu
const agreement = /^(?:да[,. ]+)?(?:соглас(?:ен|на|ны)|согласовано|договорились|так и сделаем)[.!\s]*$/iu
const proposal = /^(?:я\s+)?(?:предлагаю|предложили|давайте)\s+(.+)$/iu
const scheduling = /(?:когда|дат[ау]|времен[ия]|час).{0,45}(?:заседани|встреч|слушани)|(?:заседани|встреч|слушани).{0,40}(?:когда|дат[ау]|времен[ия])/iu
const relativeDates = /(?:^|[^а-яё])(послезавтра|сегодня|завтра)(?=$|[^а-яё])/giu
const reservation = /^[\s—–-]*(?:но|однако|только если|при условии)(?=[\s,.!?]|$)/iu
const greeting = /^(?:здравствуйте|добрый (?:день|вечер)|доброе утро|привет|(?:меня )?слышно|хорошо (?:меня )?слышно|проверка связи|подождите(?: секунду)?|секунду|минуточку)[.!?…\s]*$/iu
const filler = /^(?:да|нет|угу|ага|хорошо|понятно|ясно|спасибо|не знаю|согласен|согласна)[.!?…\s]*$/iu
const briefAnswer = /^(?:да|нет)[.!…]*$/iu
const correction = /^(?:я\s+)?(?:оговорился|оговорилась|поправлюсь)[,.!…\s]+/iu
const preference = /^(?:(?:я|мне)\s+)?(?:хочу|(?:бы\s+)?предпоч[её]л[а]?|предпочитаю|удобнее|лучше|хотел[аи]?\s+бы|бы\s+хотел[аи]?|предлагаю|давайте|давай)\s+([^.!?…]+?)\s*[.!…]*$/iu
const food = /(?<!\p{L})(?:пицц|ролл|суши|суп|паст[ау]|бургер|лапш|салат|пельмен|шаурм|сэндвич|обед|ужин|завтрак|бутерброд)\p{L}*(?!\p{L})/iu
const sharedAction = /^(?:встретиться|созвониться|перенести|начать|выехать|пойти|поехать|собраться)\s+/iu

function readPreference(text: string) {
  const phrase = text.trim().replace(/^а\s+я\s+/iu, "я ").replace(/^(я\s+)?(?:ну[,]?\s+)?хоч\s+у\s*/iu, "$1хочу ")
  return preference.exec(phrase)?.[1]
}

export function findOpenChoices(turns: readonly Turn[]) {
  const choices: { turnIds: readonly [string, string]; summary: string; question: string }[] = []
  const previous = new Map<string, { turn: Turn; preference: string }>()
  for (const right of turns) {
    const second = readPreference(right.text) ?? /^а я\s+[-—–]?\s*([\p{L}-]+)[.!…]*$/iu.exec(right.text.trim())?.[1]
    if (!right.speakerId || !second) continue
    const meal = food.test(second)
    const topic = meal ? "еда" : sharedAction.exec(second)?.[0].toLowerCase()
    if (!topic) continue
    const earlier = previous.get(topic)
    previous.set(topic, { turn: right, preference: second })
    if (!earlier || earlier.turn.speakerId === right.speakerId || earlier.preference.toLowerCase() === second.toLowerCase()) continue
    const { turn: left, preference: first } = earlier
    const question = meal ? "Что в итоге закажут участники?" : "Какой вариант выберут участники?"
    if (hasLaterAnswer(turns, [left.id, right.id], question)) continue
    choices.push({
      turnIds: [left.id, right.id],
      summary: meal ? "Участники хотят поесть. Один хочет " + first + ", другой — " + second + "."
        : "Участники обсуждали два варианта: " + first + " или " + second + ".",
      question,
    })
    previous.delete(topic)
  }
  return choices
}

function spread(points: Point[], limit: number) {
  if (points.length <= limit) return points
  return Array.from({ length: limit }, (_, index) =>
    points[Math.round(index * (points.length - 1) / (limit - 1))])
}

function shortStatement(text: string) {
  const clean = text.replace(/\s+/gu, " ").trim()
  if (clean.length <= 175) return clean
  const qualification = clean.match(/,\s+(?:но|однако|при условии)\s+.{5,95}$/iu)?.[0]
  const limit = 169 - (qualification?.length ?? 0)
  const boundary = clean.lastIndexOf(" ", limit)
  return clean.slice(0, boundary > limit / 2 ? boundary : limit).trimEnd() + "…" + (qualification ?? "")
}

function sentence(text: string) {
  const value = text.trim().replace(/[.!]+$/u, "")
  return value ? value[0].toUpperCase() + value.slice(1) + "." : ""
}

function rewrite(text: string, rules: readonly Rule[]) {
  for (const [pattern, output] of rules) {
    if (pattern.test(text)) return sentence(text.replace(pattern, output))
  }
  return ""
}

export function summarizeHearing(turns: readonly Turn[], conflicts: readonly Point[], choices = findOpenChoices(turns)) {
  const sections: Record<Section, Point[]> = { "Обсуждение": [], "Решения": [], "Что уточнить": [] }
  const seen = new Set<string>()

  function add(section: Section, text: string, ids: readonly string[]) {
    const key = text.toLowerCase().replace(/[^\p{L}\p{N}]+/gu, "")
    if (!key || seen.has(key)) return
    seen.add(key)
    sections[section].push({ text, ids })
  }

  for (const { text, ids } of conflicts) add("Что уточнить", text, ids)
  const choiceFor = new Map(choices.map(choice => [choice.turnIds[0], choice]))
  const choicesCovered = new Set(choices.flatMap(choice => [...choice.turnIds]))
  const dialogue = turns.flatMap(turn => {
    const sentences: string[] = []
    for (const item of turn.text.split(/\n+|(?<=[.!?…])\s+(?=[А-ЯЁ])/u)) {
      let text = item.trim().replace(/^(?:(?:ну|итак|значит|так|секунду)[,\s]+)+/iu, "")
      if (!text || greeting.test(text)) continue
      if (correction.test(text) && sentences.length) {
        sentences.pop()
        text = text.replace(correction, "")
      }
      if (text) sentences.push(text)
    }
    return sentences.length ? [{ ...turn, sentences }] : []
  })
  for (const [turnIndex, turn] of dialogue.entries()) {
    const choice = choiceFor.get(turn.id)
    if (choice) add("Обсуждение", choice.summary, choice.turnIds)
    if (choicesCovered.has(turn.id)) continue
    const { sentences } = turn
    const previous = dialogue[turnIndex - 1]
    const next = dialogue[turnIndex + 1]
    const previousQuestion = previous?.sentences[previous.sentences.length - 1]
    for (const [index, item] of sentences.entries()) {
      const text = item.trim()
      const key = text.replace(/[.!?]+$/u, "")
      if (filler.test(text)) {
        if (index === 0 && previousQuestion?.endsWith("?") && previous.speakerId !== turn.speakerId &&
          briefAnswer.test(text) && !sentences[1]?.match(/^(?:нет|но|подождите|точнее)[,.\s]/iu)) {
          add("Обсуждение", shortStatement(previousQuestion) + " — " + sentence(text), [previous.id, turn.id])
        }
        continue
      }
      if (text.endsWith("?")) {
        const reply = next?.sentences[0]
        const tentative = next?.sentences.some(part => /(?:не помню|не могу|не знаю|не обещаю|не уверен|если)/iu.test(part))
        if ((!reply || reply.endsWith("?") || tentative) && !hasLaterAnswer(turns, [turn.id], text)) {
          add("Что уточнить", shortStatement(text), [turn.id])
        }
        continue
      }
      if (!qualifiedDecision.test(text) && !reservation.test(sentences[index + 1] ?? "")) {
        const decision = rewrite(key, decisions)
        if (decision && !agreement.test(text)) {
          add("Решения", shortStatement(decision), [turn.id])
          continue
        }
      }
      const followUp = rewrite(key, followUps)
      if (followUp) {
        add("Что уточнить", shortStatement(followUp), [turn.id])
        continue
      }
      const intent = readPreference(key)
      const paraphrase = /^хоч/iu.test(key) && intent ? sentence("Участник хочет " + intent) : ""
      add("Обсуждение", shortStatement(rewrite(key, discussion) || paraphrase || sentence(text)), [turn.id])
    }
    if (previous && previous.speakerId !== undefined && turn.speakerId !== undefined
      && previous.speakerId !== turn.speakerId) {
      if (agreement.test(turn.text.trim()) && !qualifiedDecision.test(previous.text)) {
        const match = proposal.exec(previous.text.trim())
        if (match) add("Решения", sentence(match[1]), [previous.id, turn.id])
      }
      if (previous.text.trim().endsWith("?") && scheduling.test(previous.text)) {
        const dates = [...new Set([...turn.text.matchAll(relativeDates)].map(match => match[1].toLowerCase()))]
        if (dates.length > 1) {
          add("Что уточнить", "Дата заседания требует уточнения. Названы варианты " + dates.join(" и ") + ".",
            [previous.id, turn.id])
        }
      }
    }
  }

  const groups = Object.entries(sections).filter(([, points]) => points.length)
    .map(([section, points]) => [section, spread(points, section === "Обсуждение" ? 6 : 4)] as const)
  const covered = new Set(groups.flatMap(([, points]) => points.flatMap(point => point.ids)))
  return {
    summary: groups.length
      ? groups.map(([section, points]) => [section, ...points.map(point => point.text)].join("\n")).join("\n\n")
      : turns.some(turn => turn.text.trim()) ? "В диалоге прозвучали только короткие ответы или приветствия."
        : "В заседании пока нет реплик.",
    summaryTurnIds: turns.map(turn => turn.id).filter(id => covered.has(id)),
    summaryPoints: groups.flatMap(([section, points]) => points.map(point => ({ text: point.text, turnIds: point.ids, section }))),
  }
}
