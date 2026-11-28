// Test a single proposed clock time against an explicit bound for the same event.
const clock = /(?<![\d:])(?:[01]?\d|2[0-3]):[0-5]\d(?![\d:])/gu
const travelDay = /понедельник|вторник|сред[ауые]|четверг|пятниц[ауые]|суббот[ауые]|воскресень[ея]|сегодня|вчера|завтра|послезавтра|через сутки|на следующий день|ночью/giu
const opposite = /не (?:получится|смогу|сможем|подойд[её]т|успе|успел|прие|отправ)|друг(?:ой день|ая дата)|перенос|отмен|лишь на следующий/iu
const calendar = /январ|феврал|марта|марте|апрел|мая|мае|июн|июл|август|сентябр|октябр|ноябр|декабр|следующ|предыдущ|\d[./-]\d|числ[аоу]|недел/iu
const departures = /отправ|отъе[зх]|уезжа|уех|уехать|выезжа|выех|выезд|покину|покинут|вылет|выле[тч]/iu
const arrivals = /прибы|прибуд|прие[хзд]|приезжа|дое[хзд]|добер|достав/iu

function event(text) {
  if (departures.test(text) && arrivals.test(text)) return "несколько"
  if (departures.test(text)) return "отправление"
  if (arrivals.test(text)) return "прибытие"
  return undefined
}

function point(text) {
  const matches = [...text.matchAll(clock)]
  if (matches.length !== 1 || opposite.test(text) || calendar.test(text)) return
  const m = matches[0], [hour,minute] = m[0].split(":").map(Number)
  const left = text.slice(0,m.index).trimEnd()
  if (/(?:не в|не к|не до|не после|около|примерно в)$/iu.test(left)) return
  const comp = /(?:не раньше|не ранее|начиная с)$/iu.test(left) ? "ge" :
    /(?:не позже|не позднее|не поздней)$/iu.test(left) ? "le" :
    /(?:^|\s)после$/iu.test(left) ? "gt" : /(?:^|\s)до$/iu.test(left) ? "lt" :
    /(?:^|\s)к$/iu.test(left) ? "le" : "eq"
  const day = [...text.toLowerCase().matchAll(travelDay)].map(x=>x[0].slice(0,4))
  return { value: hour*60+minute, comp, day, event: event(text) }
}

export function fitsTimeBound(first, second) {
  const a = point(first), b = point(second)
  if (!a || !b || a.comp === b.comp || !a.event || a.event !== b.event || a.event === "несколько") return false
  const [bound, offer] = a.comp === "eq" ? [b,a] : [a,b]
  if (offer.comp !== "eq" || new Set([...a.day,...b.day]).size > 1) return false
  if (bound.comp === "ge") return offer.value >= bound.value
  if (bound.comp === "le") return offer.value <= bound.value
  if (bound.comp === "gt") return offer.value > bound.value
  if (bound.comp === "lt") return offer.value < bound.value
  return false
}
