import test from "node:test"
import assert from "node:assert/strict"
import { oppositeRequests } from "../../engine/expectations/opposite-requests.mjs"
import { analyze } from "../../engine/expectations/meeting.mjs"

const turns = (a, b) => [{id: 11, speakerId: "Лена", text: a, startMs: 900, endMs: 2500},
  {id: 14, speakerId: "Антон", text: b, startMs: 2600, endMs: 3600}]

test("opposite unqualified requests are grounded in both timed speakers", async () => {
  const rows = turns("Антон, отправляйте документы курьером.", "Не отправляйте.")
  const result = await analyze(rows, 3, async () => '{"issues":[]}', {selector: true, includeResolved: true})
  assert.deepEqual(result.candidates.map(c => [c.turnIds, c.topic]), [[[11, 14], "результат"]])
  assert.deepEqual(result.candidates[0].evidence, rows)
  assert.match(result.candidates[0].explanation, /Не отправляйте/)
  assert.equal(oppositeRequests(turns("Не покупай лампу.", "Нет, покупай!")).length, 1)
})

test("short requests preserve the boundaries of negation and quotation", () => {
  for (const [a,b] of [
    ["Не включайте музыку.", "Не включайте."],
    ["Если лампа мигает, включайте свет.", "Не включайте."],
    ["Вы включаете или включайте?", "Не включайте."],
    ["Саша, они сказали: включайте свет.", "Не включайте."],
    ["Включайте радио.", "Не включайте свет."],
    ["Проверьте, включайте ли вы свет вовремя.", "Не включайте."],
    ["Включайте.", "Переключайте."],
  ]) assert.deepEqual(oppositeRequests(turns(a,b)), [])
  const rows = turns("Покупай.", "Не покупай.")
  rows[1].splitNegation = true
  assert.deepEqual(oppositeRequests(rows), [])
})

test("a later agreement closes an explicitly opposed request", async () => {
  const rows = [...turns("Открывайте продажи.", "Не открывайте."),
    {id: 16, speakerId: "Лена", text: "Договорились, оставляем закрытыми."}]
  const complete = async (_, {format}) => ({
    select: '{"issues":[]}', resolution: "1", spans: '{}'
  })[format]
  const result = await analyze(rows, 1, complete, {selector:true, includeResolved:true})
  assert.deepEqual(result.candidates, [])
  assert.equal(result.resolved[0].agreement.id, 16)
})
