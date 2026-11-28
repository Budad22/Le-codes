import { readFile, writeFile } from "node:fs/promises"
import { attachEvidence, transcriptForServer } from "../../../engine/remote/meeting-protocol.mjs"

const [input, output] = process.argv.slice(2)
const url = process.env.MEETING_EVAL_ENDPOINT ?? "http://127.0.0.1:18740/v1/meeting/disagreements"
const key = process.env.MEETING_API_TOKEN
if (!input || !output || !key) throw Error("Provide input and output JSON paths and MEETING_API_TOKEN")
const cases = JSON.parse(await readFile(input, "utf8"))
const totals = { clips: cases.length, discrepancies: 0, foundPair: 0, foundTopic: 0,
  foundState: 0, cards: 0, clean: 0, falseAlarmsOnClean: 0, failed: 0 }
const predictions = []
for (const { key: id, turns, topic, sides, state } of cases) {
  const expected = sides.length === 2
  totals.discrepancies += Number(expected)
  totals.clean += Number(!expected)
  const started = performance.now()
  try {
    const response = await fetch(url, {
      method: "POST", headers: { "Content-Type": "application/json", Authorization: "Bearer " + key },
      signal: AbortSignal.timeout(310_000), body: JSON.stringify({ turns: transcriptForServer(turns) }),
    })
    if (!response.ok) throw Error("HTTP " + response.status)
    const report = attachEvidence(await response.json(), turns, 1)
    const cards = [...report.candidates.map(card => ({ ...card, state: "open" })),
      ...report.resolved.map(card => ({ ...card, state: "settled" }))]
    totals.cards += cards.length
    totals.falseAlarmsOnClean += Number(!expected && cards.length > 0)
    if (expected) {
      const [left, right] = sides
      const pair = cards.filter(({ turnIds: [a, b] }) =>
        (left.includes(a) && right.includes(b)) || (left.includes(b) && right.includes(a)))
      const matchingTopic = pair.filter(card => card.topic === topic)
      totals.foundPair += Number(pair.length > 0)
      totals.foundTopic += Number(matchingTopic.length > 0)
      totals.foundState += Number(matchingTopic.some(card => !state || card.state === state))
    }
    predictions.push({ id, cards: cards.map(({ turnIds, topic, explanation, state }) =>
      ({ turnIds, topic, explanation, state })), seconds: (performance.now() - started) / 1000 })
  } catch (error) {
    totals.failed++
    predictions.push({ id, error: error.message })
  }
  console.log(id, predictions.at(-1).error ?? "ok")
  await writeFile(output, JSON.stringify({ totals, predictions }, null, 2))
}
console.log(JSON.stringify(totals))
