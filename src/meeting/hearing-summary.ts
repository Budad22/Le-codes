import type { Turn } from "../contracts/meeting-engine"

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
  [/^(?:суд\s+)?(?:исследуем|исследовали|исследовал|исследует)\s+(.+)$/iu, "Изучили $1"],
  [/^(?:суд\s+)?(?:рассматриваем|рассмотрели|рассмотрел|рассматривает)\s+(.+)$/iu, "Рассматривали $1"],
  [/^(?:я\s+)?прошу\s+(.+)$/iu, "Заявлена просьба $1"],
  [/^(?:я\s+)?(?:представил[аи]?|передал[аи]?)\s+(.+)$/iu, "В заседании представили $1"],
  [/^(?:представитель|истец|ответчик|свидетель)\s+(?:пояснил[а]?|сообщил[а]?|подтвердил[а]?)\s*,?\s*что\s+(.+)$/iu, "Сообщалось, что $1"],
]

const followUps: readonly Rule[] = [
  [/^(?:(?:нам|сторонам)\s+)?(?:нужно|необходимо|надо|предстоит)\s+(.+)$/iu, "$1"],
  [/^(?:мы\s+)?сверим\s+(.+)$/iu, "Сверить $1"],
  [/^(?:я\s+)?уточню\s+(.+)$/iu, "Уточнить $1"],
]

const themes: readonly Rule[] = [
  [/ходатайств/iu, "Обсуждалось ходатайство."],
  [/вызов.{0,16}свидетел|извещени.{0,16}свидетел/iu, "Обсуждался вызов свидетеля."],
  [/подпис.{0,30}акт|акт.{0,30}подпис/iu, "Обсуждалось подписание акта."],
  [/запис[ьи].{0,18}(?:с камер|видео)|видеозапис/iu, "Обсуждалась видеозапись."],
  [/(?:дата|время|когда|перенос|назнач).{0,35}(?:заседани|встреч)|(?:заседани|встреч).{0,35}(?:завтра|сегодня|дата|время|перенос)/iu,
    "Обсуждались сроки следующего заседания."],
  [/(?:сумм|стоимост|оплат|рубл)/iu, "Обсуждались расчёты."],
  [/(?:документ|оригинал|доказательств)/iu, "Обсуждались материалы дела."],
]

const qualifiedDecision = /\?|(?:^|[\s,])(?:если|но|якобы|пока не|при условии|планиру[ею]т?)(?=[\s,.]|$)/iu
const agreement = /^(?:да[,. ]+)?(?:соглас(?:ен|на|ны)|согласовано|договорились|так и сделаем)[.!\s]*$/iu
const proposal = /^(?:я\s+)?(?:предлагаю|предложили|давайте)\s+(.+)$/iu
const scheduling = /(?:когда|дат[ау]|времен[ия]|час).{0,45}(?:заседани|встреч|слушани)|(?:заседани|встреч|слушани).{0,40}(?:когда|дат[ау]|времен[ия])/iu
const relativeDates = /(?:^|[^а-яё])(послезавтра|сегодня|завтра)(?=$|[^а-яё])/giu
const reservation = /^[\s—–-]*(?:но|однако|только если|при условии)(?=[\s,.!?]|$)/iu
const greeting = /^(?:здравствуйте|добрый (?:день|вечер)|доброе утро|привет|меня слышно|хорошо (?:меня )?слышно|проверка связи)[.!?\s]*$/iu
const filler = /^(?:да|нет|угу|ага|хорошо|понятно|ясно|спасибо|не знаю|согласен|согласна)[.!?\s]*$/iu
const report = /^(?:я\s+)?(?:думаю|считаю|полагаю|говорю)(?:\s*,\s*(?:что\s+)?|\s+что\s+)(.+)$/iu

function shortStatement(text: string) {
  const clean = text.replace(/\s+/gu, " ").trim()
  if (clean.length <= 145) return clean
  const boundary = clean.lastIndexOf(" ", 140)
  return clean.slice(0, boundary > 50 ? boundary : 140).trimEnd() + "…"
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

export function summarizeHearing(turns: readonly Turn[], conflicts: readonly Point[]) {
  const sections: Record<Section, Point[]> = { "Обсуждение": [], "Решения": [], "Что уточнить": [] }
  const seen = new Set<string>()

  function add(section: Section, text: string, ids: readonly string[]) {
    const key = text.toLowerCase().replace(/[^\p{L}\p{N}]+/gu, "")
    if (!key || text.length > 195 || seen.has(key) || sections[section].length === 2) return
    seen.add(key)
    sections[section].push({ text, ids })
  }

  for (const { text, ids } of conflicts) add("Что уточнить", text, ids)
  const topics = new Map<string, string>()
  const shortExchange = turns.filter(turn => turn.text.trim()).length <= 3
  let fallback: (Point & { tentative: boolean }) | undefined
  let unanswered: Point | undefined
  let previous: Turn | undefined
  for (const turn of turns) {
    const sentences = turn.text.split(/\n+|(?<=[.!?])\s+(?=[А-ЯЁ])/u)
    for (const [index, item] of sentences.entries()) {
      const text = item.trim().replace(/^(?:(?:ну|итак|значит)[,\s]+)+/iu, "")
      if (!text) continue
      const key = text.replace(/[.!?]+$/u, "")
      for (const [pattern, label] of themes) {
        if (pattern.test(key) && !topics.has(label)) topics.set(label, turn.id)
      }
      if (greeting.test(text) || filler.test(text)) continue
      if (text.endsWith("?")) {
        unanswered = { text: shortStatement(text), ids: [turn.id] }
        continue
      }
      const reported = report.exec(key)
      const statement = shortStatement(reported?.[1] ?? key)
      if (!fallback || statement.length > fallback.text.length) {
        fallback = { text: statement, ids: [turn.id], tentative: reported !== null }
      }
      if (!qualifiedDecision.test(text) && !reservation.test(sentences[index + 1] ?? "")) {
        const decision = rewrite(key, decisions)
        if (decision && !agreement.test(text)) {
          add("Решения", decision, [turn.id])
          continue
        }
      }
      const next = rewrite(key, followUps)
      if (next) {
        add("Что уточнить", next, [turn.id])
        continue
      }
      add("Обсуждение", rewrite(key, discussion), [turn.id])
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
    previous = turn
  }

  if (!fallback && unanswered) add("Что уточнить", unanswered.text, unanswered.ids)
  if (!sections["Обсуждение"].length) {
    const hasOutcome = sections["Решения"].length || sections["Что уточнить"].length
    if (!hasOutcome && fallback && (shortExchange || !topics.size)) {
      const lead = fallback.tentative ? "Предположение — " : "Основная мысль — "
      add("Обсуждение", sentence(lead + fallback.text), fallback.ids)
    } else if (fallback || !unanswered) {
      for (const [label, id] of topics) add("Обсуждение", label, [id])
    }
  }

  const groups = Object.entries(sections).filter(([, points]) => points.length)
  return {
    summary: groups.length
      ? groups.map(([section, points]) => [section, ...points.map(point => point.text)].join("\n")).join("\n\n")
      : turns.some(turn => turn.text.trim()) ? "В диалоге прозвучали только короткие ответы или приветствия."
        : "В заседании пока нет реплик.",
    summaryTurnIds: [...new Set(groups.flatMap(([, points]) => points.flatMap(point => point.ids)))],
  }
}
