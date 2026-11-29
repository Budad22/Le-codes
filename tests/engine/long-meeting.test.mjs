import assert from "node:assert/strict"
import test from "node:test"
import { analyze } from "../../engine/expectations/meeting.mjs"

test("distant claims retain their source IDs and a later agreement closes the issue", async () => {
  const turns = Array.from({ length: 36 }, (_, i) => ({
    id: "turn-" + i, speakerId: i % 2 ? "Б" : "А", startMs: i * 8000, endMs: i * 8000 + 7500,
    text: ("Документы для следующей группы перечислены в памятке. Записи проверили. ").repeat(4),
  }))
  turns[0].text = "Лак витрины остаётся матовым."
  turns[21].text = "Лак витрины будет глянцевым."
  const calls = []
  const complete = async (messages, { format }) => {
    const text = messages[1].content
    calls.push(text)
    if (format === "verify") {
      assert.match(text, /остаётся матовым/)
      assert.match(text, /будет глянцевым/)
      return JSON.stringify({ checks: [{ id: 1, keep: !text.includes("глянец принимаю") }] })
    }
    const a = text.match(/^(\d+)\. А: Лак витрины остаётся/m)
    const b = text.match(/^(\d+)\. Б: Лак витрины будет/m)
    return JSON.stringify({ issues: a && b ? [{ evidence: [+a[1], +b[1]], issue: "результат",
      explanation: "Покрытие матовое или глянцевое.", question: "Какое покрытие выбрать?" }] : [] })
  }
  const { candidates } = await analyze(turns, 1, complete)
  assert.deepEqual(candidates.map(c => c.turnIds), [["turn-0", "turn-21"]])
  assert.equal(candidates[0].evidence[1].startMs, 21 * 8000)
  turns[35].text = "Да, глянец принимаю."
  assert.deepEqual((await analyze(turns, 2, complete)).candidates, [])
  assert.ok(calls.length > 4)
  assert.ok(calls.every(call => call.length < 5300))
})
