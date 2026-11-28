// Explain a seating shortfall only when one speaker requests a capacity and
// the other gives a smaller, unambiguous number of seats for the booking.
const ones = ["ноль", "один", "два", "три", "четыре", "пять", "шесть", "семь", "восемь", "девять",
  "десять", "одиннадцать", "двенадцать", "тринадцать", "четырнадцать", "пятнадцать", "шестнадцать",
  "семнадцать", "восемнадцать", "девятнадцать"]
const tens = ["двадцать", "тридцать", "сорок", "пятьдесят", "шестьдесят", "семьдесят", "восемьдесят", "девяносто"]
const numbers = new Map([...ones.map((word, i) => [word, i]), ...tens.map((word, i) => [word, (i + 2) * 10]),
  ["одно", 1], ["одна", 1], ["две", 2]])
const countPattern = new RegExp("(?<![\\p{L}\\p{N}.,])(?:\\d{1,4}|" + tens.join("|") +
  ")(?:\\s+(?:" + ones.slice(1, 10).concat(["одно", "одна", "две"]).join("|") +
  "))?(?![\\p{L}\\p{N}])|(?<![\\p{L}\\p{N}])(?:" + [...numbers.keys()].join("|") + ")(?![\\p{L}\\p{N}])", "gu")
const unit = /^\s+(?:посадочных\s+)?(мест(?:о|а)?|человек(?:а)?|людей|участник(?:а|ов)?)(?!\p{L})/u
const qualified = /(?:^|[^\p{L}])(?:не|если|или|вроде|примерно|около|почти|от|до|более|менее|больше|меньше|плюс|вместо|другой|дополнительно|добав\p{L}*|возможно)(?!\p{L})|[?+]|\d\s*[-–—.,]\s*\d/iu
const request = /(?:нуж(?:ен|но|на|ны)|понадоб|требу|записал|заявлен)/u
const reservation = /(?:заброниров|зарезервир|вмеща|вместимость|оформили бронь)/u

function amount(text, seatsOnly) {
  if (qualified.test(text)) return
  const counts = new Set()
  for (const m of text.matchAll(countPattern)) {
    const noun = text.slice(m.index + m[0].length).match(unit)?.[1]
    if (!noun || (seatsOnly && !noun.startsWith("мест"))) return
    const n = /^\d+$/u.test(m[0]) ? Number(m[0]) : m[0].split(/\s+/u).reduce((sum, w) => sum + numbers.get(w), 0)
    if (!Number.isSafeInteger(n) || n < 1) return
    counts.add(n)
  }
  if (counts.size === 1) return counts.values().next().value
}

function seats(n) {
  if (n % 100 >= 11 && n % 100 <= 14) return "мест"
  if (n % 10 === 1) return "место"
  if (n % 10 >= 2 && n % 10 <= 4) return "места"
  return "мест"
}

export function seatingProblem(card) {
  if (card.topic !== "количество" || card.evidence?.length !== 2) return
  for (const [want, have] of [card.evidence, [...card.evidence].reverse()]) {
    const a = want.text.toLowerCase(), b = have.text.toLowerCase()
    if (!request.test(a) || !reservation.test(b) || !/(?:зал|аудитори|комнат|бронь|посадочн)/u.test(a + " " + b)) continue
    const required = amount(a, false), booked = amount(b, true)
    if (!(required > booked)) continue
    const gap = required - booked
    return {
      problem: "Запрос — " + required + " " + seats(required) + ", доступно " + booked + ". Разница — " + gap + " " + seats(gap) + ".",
      question: "Как разместить всех участников с учётом этой разницы?",
    }
  }
}
