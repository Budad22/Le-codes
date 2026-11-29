import type { Turn } from "../contracts/meeting-engine"

const fillers = new Set(("какой какую какие который подтвердить источник точно сумма сколько были было будет каждый всегда день когда какая " +
  "сказал пока возможно вроде наверное проверил решили договорились участники вариант предпочёл хотел хочу встретиться удобнее " +
  "итоге рубли рублей тысяча сегодня завтра вчера что кто или для мне ещё этот это как где нет").split(" ").map(word => word.slice(0, 4)))
const weekday = /понедельник|вторник|сред[ауые]|четверг|пятниц|суббот|воскресень/giu
const month = /(?<!\p{L})(?:января|февраля|марта|апреля|мая|июня|июля|августа|сентября|октября|ноября|декабря)(?!\p{L})/giu
const uncertain = /\?|(?:^|[\s,])(?:если|может быть|возможно|вроде|наверное|предлагаю|не знаю|не уверен[аы]?|не помню|не решили|не договорились|не проверил[аи]?|не согласовали|не выбрали|не подтвер\p{L}*|не соглас\p{L}*|пока не)(?=[\s,.!?]|$)/iu
const confirmed = /подтвер|подтверж|проверил|уточнил|оговорил|поправ|ошиб|по (?:журналу|накладной|документам|выписке|квитанции)|согласно|точно|на самом деле/iu
const decision = /(?:решили|договорились|согласовали|выбираем|выбрали|закажем|заказали|бер[её]м|остановились|утвердили|в итоге|тогда берём)/iu
const money = /\d[\d\s.,]*(?:руб|тыс|₽)|(?:сто|двести|триста|четыреста|тысяч\p{L}*|миллион\p{L}*)\s*(?:руб|₽)|(?:две|три|четыре|пять|шесть|семь|восемь|девять|десять)\s+тысяч/iu
const count = /(?:^|\s)(?:\d+|один|одну|одно|два|две|три|четыре|пять|шесть|семь|восемь|девять|десять)(?=[\s,.!]|$)/iu

export function topicWords(text: string) {
  const words = text.toLowerCase().replace(/ё/gu, "е").replace(weekday, "").replace(month, "").match(/[а-я]{3,}/gu) ?? []
  return new Set(words.map(word => word.slice(0, 4)).filter(word => !fillers.has(word)))
}

export function questionKind(text: string) {
  if (/(?:^|\s)(?:кто|кому|у кого|чей|чья|чьи|чьё)(?:\s|\?)/iu.test(text)) return "person"
  if (/во сколько|когда|в какой день|дат[ауые]|в какое время|какое время/iu.test(text)) return "date"
  if (/сумм|бюджет|стоимост|сколько стои[тл]|рубл|денег|пополн|цифр|вносил|выделил|заложил|заплати|потрат|обойд[её]тся/iu.test(text)) return "amount"
  if (/сколько|количеств/iu.test(text)) return "quantity"
  if (/что.{0,24}зака[жз]|выбер|выбра|вариант|предпоч| или /iu.test(text)) return "choice"
  return ""
}

export function expensePurpose(text: string) {
  return /(?:^|\s)(?:на|за)\s+(?!сколько|кажд|како|каку)([а-яё]{4,})/iu.exec(text)?.[1].toLowerCase().slice(0, 4)
}

export function hasLaterAnswer(turns: readonly Turn[], ids: readonly string[], question: string) {
  const kind = questionKind(question)
  const evidence = question.startsWith("Что может подтвердить реплику «")
  if ((!kind && !evidence) || !ids.length) return false
  const sources = turns.filter(turn => ids.includes(turn.id))
  if (sources.length !== ids.length) return false
  const end = turns.indexOf(sources[sources.length - 1])
  if (end === turns.length - 1) return false
  const terms = topicWords(sources.map(turn => turn.text).join(" "))
  return turns.slice(end + 1).some((turn, offset) => {
    const text = turn.text.trim()
    if (uncertain.test(text)) return false
    const shared = [...topicWords(text)].filter(term => terms.has(term)).length
    const related = shared > 0
    const direct = offset === 0 && turn.speakerId !== turns[end].speakerId
    if (evidence) return related && (confirmed.test(text) || decision.test(text))
    if (kind === "choice") return (decision.test(text) && related) ||
      (offset === 0 && /кажд(?:ый|ому).{0,20}сво[её]/iu.test(text)) ||
      (direct && /^(?:да[, ]+)?(?:согласен|согласна|так и сделаем)[.! ]*$/iu.test(text))
    if (kind === "amount") {
      if (/ежедневн|каждый день/iu.test(question) &&
        !/ежедневн|каждый день|в день|все дни|от\s+\d[\d ]*\s+до\s+\d/iu.test(text) &&
        (text.match(new RegExp(money.source, "giu")) ?? []).length < 2) return false
      const purpose = expensePurpose(question) ?? sources.map(turn => expensePurpose(turn.text)).find(Boolean)
      const answeredPurpose = expensePurpose(text)
      if (purpose && answeredPurpose && purpose !== answeredPurpose) return false
      return (related && money.test(text)) ||
        (direct && /^(?:по |примерно |около )?\d[\d\s.,]*(?:руб\p{L}*|₽|тыс\p{L}*)?[.! ]*$/iu.test(text))
    }
    if (kind === "date") {
      const date = [...text.matchAll(weekday)].length === 1 || /\d{1,2}[.:]\d{2}|\d{1,2}\s+(?:января|февраля|марта|апреля|мая|июня|июля|августа|сентября|октября|ноября|декабря)|завтра|сегодня/iu.test(text)
      const disputed = sources.length > 1 && !sources.some(source => source.text.includes("?"))
      const shortDate = /^(?:в |во |на )?(?:\p{L}+|\d{1,2}:\d{2}|\d{1,2}\s+\p{L}+)[.!]?$/iu.test(text)
      if (disputed) return date && confirmed.test(text) && shared >= Math.min(2, terms.size) && related
      return date && (related || (direct && shortDate))
    }
    if (kind === "quantity") return count.test(text) && !money.test(text) &&
      (related || (direct && text.split(/\s+/u).length === 1))
    return (related && (/(?:\s[А-ЯЁ][а-яё]{2,}|(?:^|\s)я\s|возьму на себя)/u.test(text) ||
      /(?:^|\s)(?:мой|моего|мои|мо[её]|моя|моей)(?=[\s.,!]|$)/iu.test(text) ||
      (decision.test(text) && /(?:передать|переда[её]м|назначили|поручили)\s+[^.!?]{0,80}(?:ому|ему|нику|тору|анде|ране|нтру)(?=[.!?,\s]|$)/iu.test(text)))) ||
      (direct && /^[А-ЯЁ][а-яё]+(?: [А-ЯЁ][а-яё]+)?[.!]?$/u.test(text) && !/^(?:Хорошо|Понятно|Спасибо|Пока|Позже)/iu.test(text))
  })
}

export function isAnsweredSuggestion(turns: readonly Turn[], ids: readonly string[], question: string) {
  if (hasLaterAnswer(turns, ids, question)) return true
  if (ids.length !== 1) return false
  const last = turns.findIndex(turn => turn.id === ids[0])
  const reply = turns[last]
  if (!reply || !decision.test(reply.text) || uncertain.test(reply.text) ||
      /надо|нужно|предстоит|проверить|уточнить|сверить/iu.test(reply.text)) return false
  const terms = topicWords(reply.text)
  const throughReply = turns.slice(0, last + 1)
  return turns.slice(0, last).some(ask => ask.text.includes("?") &&
    [...topicWords(ask.text)].some(term => terms.has(term)) &&
    hasLaterAnswer(throughReply, [ask.id], ask.text) &&
    !hasLaterAnswer(throughReply.slice(0, -1), [ask.id], ask.text))
}
