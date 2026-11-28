const house = /(?<![\p{L}\p{N}])(?:дом(?:а|е|ом|у)?|д\.)\s*(?:№\s*)?(\d{1,6}[а-яёa-z]?)(?![\p{L}\p{N}/-])/giu
const recorded = /(?:указал(?:а|и)?|указан\p{L}*|записан\p{L}*|значится|назвали адрес)/iu
const correction = /(?:ошибк\p{L}*|опечатк\p{L}*|неверно|неправильно|правильный (?:адрес|номер дома))/iu
const address = /(?:адрес|номер дома)/iu
const addressHolder = /адрес\p{L}*\s+(истц|ответчик|свидетел|потерпевш|подсудим)/iu
const latinLetters = "ABEKMHOPCTYX"
const cyrillicLetters = "АВЕКМНОРСТУХ"

function houseNumber(text) {
  const matches = [...text.matchAll(house)]
  return matches.length === 1 ? matches[0][1].toUpperCase() : undefined
}

function canonicalHouse(number) {
  return number.replace(/[ABEKMHOPCTYX]$/u, letter => cyrillicLetters[latinLetters.indexOf(letter)])
}

export function compatibleHouseLabels(left, right, question) {
  if (!/номер дома|дом\p{L}*|адрес|литер|анкет/iu.test(question)) return false
  const a = houseNumber(left)
  const b = houseNumber(right)
  return Boolean(a && b && a !== b && canonicalHouse(a) === canonicalHouse(b))
}

export function recordedAddressCorrections(turns, questionOnly) {
  const cards = []
  for (let index = 1; index < turns.length; index++) {
    const current = turns[index]
    const newNumber = houseNumber(current.text)
    if (!newNumber || questionOnly(current.text)) continue
    // A nearby correction ties the second number to the same record. Different
    // addresses mentioned in unrelated statements need the ordinary model path.
    const exchange = turns.slice(Math.max(0, index - 3), index + 1).map(turn => turn.text).join("\n")
    if (!correction.test(exchange) || (!address.test(current.text) && !correction.test(current.text))) continue
    const earlier = turns.slice(Math.max(0, index - 4), index).reverse().find(turn => houseNumber(turn.text))
    if (!earlier || questionOnly(earlier.text) || !recorded.test(earlier.text)) continue
    const oldHolder = earlier.text.match(addressHolder)?.[1].toLowerCase()
    const newHolder = current.text.match(addressHolder)?.[1].toLowerCase()
    if (oldHolder && newHolder && oldHolder !== newHolder) continue
    const oldNumber = houseNumber(earlier.text)
    if (canonicalHouse(oldNumber) === canonicalHouse(newNumber)) continue
    cards.push({ turnIds: [earlier.id, current.id], askTurnIds: [current.id],
      question: `Какой номер дома в указанном адресе верный: ${oldNumber} или ${newNumber}?` })
  }
  return cards
}

const onlySms = /(?:только|лишь)\s+(?:по\s+)?(?:смс|sms)(?![\p{L}\p{N}])/iu
const paper = /бумажн\p{L}*/iu
const receipt = /расписк\p{L}*/iu
const doc = /постановлен|повестк|решени|извещени/iu
const bothSpeakers = /\s+(?:согласно|по (?:словам|показаниям))\s+говорящ\p{L}*\s+\d+\s+и\s+говорящ\p{L}*\s+\d+(?=\?)/iu

export function clarifyQuestion(left, right, question) {
  const [sms, written] = onlySms.test(left) ? [left, right] : [right, left]
  const kind = sms.match(doc)?.[0]
  if (kind && onlySms.test(sms) && paper.test(written) && receipt.test(written) &&
      written.match(doc)?.[0].toLowerCase() === kind.toLowerCase()) {
    return "Получали ли вы бумажную копию этого документа помимо СМС и, если получали, когда?"
  }
  return question.replace(bothSpeakers, "")
}

const amountQuestion = /сколько|количеств|сумм|значени|масса|массу|(?<!\p{L})вес/iu
const amount = /(?<![\p{L}\p{N}.,+−-])(?:(не меньше|не менее|как минимум|не больше|не более|как максимум)\s+)?([+−-]?\d+(?:[.,]\d+)?)\s+(копи|комплект|килограмм|грамм|рубл|штук|лист|экземпляр|пап|метр|литр)\p{L}*(?![\p{L}\p{N}])/iu

function quantity(text) {
  if ((text.match(/\d+(?:[.,]\d+)*/gu) ?? []).length !== 1) return undefined
  const match = text.match(amount)
  if (!match) return undefined
  const [, bound, raw, unit] = match
  const value = Number(raw.replace(",", ".").replace("−", "-"))
  if (!Number.isFinite(value)) return undefined
  const minimum = !bound || /меньше|менее|минимум/iu.test(bound) ? value : -Infinity
  const maximum = !bound || minimum === -Infinity ? value : Infinity
  return { minimum, maximum, unit: unit.toLowerCase(), bound }
}

export function compatibleQuantities(left, right, question) {
  if (!amountQuestion.test(question)) return false
  const first = quantity(left)
  const second = quantity(right)
  return Boolean(first && second && (first.bound || second.bound) && first.unit === second.unit &&
    Math.max(first.minimum, second.minimum) <= Math.min(first.maximum, second.maximum))
}

const futureAvailability = /(?<!\p{L})с?(?:мож(?:ет|ем|ешь|ете)|могут)(?!\p{L})/iu
const schedulingDate = /(?:сред[ауы]|четверг|пятниц|понедельник|вторник|суббот|воскресен|январ|феврал|март|апрел|ма[яй]|июн|июл|август|сентябр|октябр|ноябр|декабр|завтра)/iu

export function schedulingAvailability(left, right, question) {
  return /^кто\s+(?:не\s+)?с?(?:может|могут)(?!\p{L})/iu.test(question) &&
    schedulingDate.test(left + " " + right) && futureAvailability.test(left) && futureAvailability.test(right)
}
