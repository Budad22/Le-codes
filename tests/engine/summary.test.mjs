import test from "node:test"
import assert from "node:assert/strict"
import { extractSummary } from "../../engine/expectations/summary.mjs"

function summarize(reply) {
  return extractSummary([
    { id: 1, speakerId: "Лена", text: "Предлагаю подписать весь пакет сегодня." },
    { id: 2, speakerId: "Олег", text: reply },
  ], 1)
}

test("a reserved acceptance does not record the whole proposal as agreed", () => {
  for (const reply of ["Согласен, но без приложения.", "Согласен. Но без приложения.",
    "Согласен! — Только при отсрочке.", "Вряд ли подойдёт.", "Принимаю при условии отсрочки."]) {
    assert.equal(summarize(reply).decisions.length, 0)
  }
  assert.deepEqual(summarize("Согласен.").decisions[0].turnIds, [1, 2])
})

test("the recap includes unresolved cards from the current transcript", async () => {
  const { summarize } = await import("../../engine/expectations/meeting.mjs")
  const turns = [{ id: 5, speakerId: "Ира", text: "Заказала пятнадцать." },
    { id: 8, speakerId: "Лена", text: "Привезут восемь." }]
  const question = "Сколько кресел следует привезти?"
  const assessment = { revision: 2, candidates: [{ question, turnIds: [5, 8], evidence: turns }] }
  assert.deepEqual(summarize(turns, 2, assessment).open[0], { text: question, turnIds: [5, 8], evidence: turns })
  assert.equal(summarize(turns, 3, assessment).open.length, 0)
})

test("reported agreements and expressions of doubt do not close a meeting decision", () => {
  for (const reply of ["Они вчера договорились.", "Он сказал, что согласен.",
    "Мне сказали, что он согласен.", "Сомневаюсь, что нам это подойдёт.",
    "Не думаю, что это подойдёт."]) {
    assert.equal(summarize(reply).decisions.length, 0, reply)
  }
  assert.equal(summarize("Думаю, что нам это подойдёт.").decisions.length, 1)
})

test("export preserves turn timestamps and includes only current findings", async () => {
  const { meetingText } = await import("./local-model/web/meeting-export.mjs")
  const turns = [{id: 1, speakerId: "А", text: "Нужно восемь.", startMs: 1000, endMs: 3100},
    {id: 2, speakerId: "Б", text: "Взял четыре.", startMs: 4000, endMs: 5100}]
  const report = { revision: 1, candidates: [{turnIds: [1,2], evidence: turns, topic: "количество",
    explanation: "Восемь или четыре.", question: "Сколько нужно?"}] }
  assert.match(meetingText(turns, 1, report), /\[1\] 0:01–0:03 А: Нужно восемь\./)
  assert.match(meetingText(turns, 1, report), /Расхождения\n\[1, 2\] Количество\. Восемь или четыре\./)
  assert.doesNotMatch(meetingText(turns, 2, report), /Расхождения|Сколько нужно/)
})

test("a two-speaker recap includes the other speaker's substantive position", async () => {
  const { extractSummary } = await import("../../engine/expectations/summary.mjs")
  const turns = [{id: 1, speakerId: "А", text: "На совещание записалось 20 человек. Мне нужен зал на 20 мест."},
    {id: 2, speakerId: "Б", text: "Я забронировал маленький зал. Там всего 10 мест."},
    {id: 3, speakerId: "А", text: "Хорошо, что мы это заметили. Надо подумать, как поступить."}]
  assert.deepEqual(new Set(extractSummary(turns, 1).summary.flatMap(n => n.evidence.map(t => t.speakerId))),
    new Set(["А", "Б"]))
})

test("a brief objection survives between two longer proposals by the other speaker", () => {
  const turns = [{id: 1, speakerId: "А", text: "Включайте рекламу сразу после заставки."},
    {id: 2, speakerId: "Б", text: "Не включайте."},
    {id: 3, speakerId: "А", text: "Потом запустите основную запись."}]
  assert.ok(extractSummary(turns, 1).summary.some(note => note.turnIds.includes(2)))
})
