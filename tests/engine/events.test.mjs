import test from "node:test"
import assert from "node:assert/strict"
import { findDialogueEvents } from "../../engine/expectations/events.mjs"

test("historical disagreements keep both voices and the later concession on their original timeline", async () => {
  const turns = Array.from({ length: 15 }, (_, i) => ({
    id: "turn-" + i, startMs: i * 1000, speakerId: i % 2 ? "А" : "Б",
    text: ["Обсудим записи.", "Я записала пять.", "Я помню три.", "Да, три, я исправлю."][i] ?? "Продолжим обсуждение.",
  }))
  const events = await findDialogueEvents(turns, async (_, content) => {
    const lines = content.split("\n")
    const find = (quote) => lines.findIndex(s => s.endsWith(quote)) + 1
    const [a, b, end] = turns.slice(1, 4).map(t => find(t.text))
    return JSON.stringify({ issues: a && b ? [[a,b,"количество",end], [a,b,"место",a]] : [] })
  })
  assert.equal(events.length, 1)
  assert.deepEqual(events[0].turnIds, ["turn-1", "turn-2"])
  assert.equal(events[0].agreement.id, "turn-3")
  assert.equal(events[0].agreement.startMs, 3000)
})

test("a speaker repeating their own alternative leaves the disagreement open", async () => {
  const turns = [
    {id: 1, speakerId: "А", text: "На фотографии фургон."},
    {id: 2, speakerId: "Б", text: "Нет, там автобус."},
    {id: 3, speakerId: "А", text: "Я всё-таки вижу фургон."},
    {id: 4, speakerId: "А", text: "Ты прав, это автобус."},
  ]
  const run = end => findDialogueEvents(turns, async () => JSON.stringify({issues:[[1,2,"другое",end]]}))
  assert.equal((await run(3))[0].agreement, undefined)
  assert.equal((await run(4))[0].agreement.id, 4)
})
