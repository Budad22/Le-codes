// Nominate neighboring statements for the trained pair verifier. A contrast by
// itself does not establish either a disagreement or its subject.
const scales = [
  ["стоимость", /(?:дорог|завышен|не по карману)/u, /(?:деш[её]в|доступн|недорог)/u],
  ["срок", /(?:сейчас|сразу|сегодня|срочно|откладывать нельзя|не стоит откладывать)/u,
    /(?:позже|подожд|отлож|пока.{0,20}не планир|не спеш)/u],
  ["количество", /(?:больш|высок|сильн|мног|избыт)/u, /(?:небольш|мал|низк|слаб|недостат)/u],
  ["другое", /(?:опас|рискован)/u, /(?:безопас|не опас)/u],
  ["другое", /(?:слишком холод|холодно|прохладно)/u, /(?:слишком жар|жарко|душно)/u],
]

function opposite(left, right, a, b) {
  // Exclude a positive stem contained entirely within its own negation.
  const first = t => a.test(t.replace(new RegExp(b.source, "gu"), " "))
  return (first(left) && b.test(right)) || (first(right) && b.test(left))
}

export function nearbyContrasts(turns, order) {
  const pairs = []
  for (let i = 0; i < turns.length; i++) {
    const left = turns[i]
    for (const right of turns.slice(i + 1, i + 3)) {
      const gap = order.get((right.original ?? right).id) - order.get((left.original ?? left).id)
      if (gap < 1 || gap > 2 || left.speakerId === right.speakerId) continue
      const a = left.text.toLowerCase(), b = right.text.toLowerCase()
      const match = scales.find(([,high,low]) => opposite(a, b, high, low))
      if (!match) continue
      const topic = match[0] === "количество" && /(?:цен[ауы]|стоимост|тариф)/u.test(a + " " + b)
        ? "стоимость" : match[0]
      pairs.push({ topic, turnIds: [left.id, right.id], evidence: [left, right],
        explanation: left.text + " / " + right.text, question: "Что уточнить по теме «" + topic + "»?" })
    }
  }
  return pairs
}
