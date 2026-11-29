import test from "node:test"
import assert from "node:assert/strict"
import { extractSummary } from "../../engine/expectations/summary.mjs"
import { roughRecapCases } from "./hearing/rough-recap-cases.mjs"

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


test("the native protocol condenses decisions and follow-ups without repeating the dialogue", async () => {
  const { summarizeHearing } = await import("../../src/meeting/hearing-summary.ts")
  const turns = [
    { id: "hello", text: "Здравствуйте, хорошо меня слышно?" },
    { id: "evidence", text: "Суд исследовал акт приёма работ." },
    { id: "decision", text: "Суд отложил заседание на 2 декабря." },
    { id: "next", text: "Нужно проверить подпись подрядчика." },
  ]
  const { summary, summaryTurnIds } = summarizeHearing(turns, [])
  assert.equal(summary, "Обсуждение\nИзучили акт приёма работ.\n\nРешения\nПеренесли заседание на 2 декабря.\n\nЧто уточнить\nПроверить подпись подрядчика.")
  assert.deepEqual(summaryTurnIds, ["evidence", "decision", "next"])
  for (const { text } of turns) assert.ok(!summary.includes(text), text)
})

test("the native protocol leaves a conditional agreement and an ambiguous date unresolved", async () => {
  const { summarizeHearing } = await import("../../src/meeting/hearing-summary.ts")
  const { summary, summaryTurnIds } = summarizeHearing([
    { id: "first", speakerId: "0", text: "Когда будет заседание?" },
    { id: "second", speakerId: "1", text: "Думаю, завтра или сегодня." },
    { id: "proposal", speakerId: "0", text: "Предлагаю вызвать свидетеля." },
    { id: "answer", speakerId: "1", text: "Согласен. Но только если будет доступен." },
  ], [])
  assert.match(summary, /Дата заседания требует уточнения/u)
  assert.match(summary, /завтра и сегодня/u)
  assert.doesNotMatch(summary, /^Решения$/mu)
  assert.match(summary, /вызвать свидетеля/u)
  assert.match(summary, /только если будет доступен/u)
  assert.deepEqual(summaryTurnIds, ["first", "second", "proposal", "answer"])
})

test("the local recap keeps several topics, a correction and an exact ruling in a rough dialogue", async () => {
  const { summarizeHearing } = await import("../../src/meeting/hearing-summary.ts")
  const reference = roughRecapCases[0]
  const { summary, summaryTurnIds } = summarizeHearing(reference.turns.map(turn => ({ ...turn, id: String(turn.id) })), [])
  for (const fact of reference.expected) assert.match(summary, fact)
  assert.doesNotMatch(summary, /основная мысль|главная мысль|8 тысяч/iu)
  assert.deepEqual(summaryTurnIds, ["1", "2", "3", "5"])
})

test("the on-device recap keeps the start, middle and end of unstructured material", async () => {
  const { summarizeHearing } = await import("../../src/meeting/hearing-summary.ts")
  const turns = Array.from({ length: 12 }, (_, index) => ({
    id: String(index), text: "В журнале отметка за день " + (index + 1) + ".",
  }))
  const { summary, summaryTurnIds } = summarizeHearing(turns, [])
  assert.equal(summaryTurnIds.length, 6)
  assert.equal(summaryTurnIds[0], "0")
  assert.equal(summaryTurnIds.at(-1), "11")
  assert.ok(summaryTurnIds.some(id => id === "4" || id === "7"), summary)
})


test("a single unstructured statement and a single question each produce a useful protocol", async () => {
  const { summarizeHearing } = await import("../../src/meeting/hearing-summary.ts")
  const direct = summarizeHearing([{ id: "one", text: "Я думаю, оригинал находится в архиве." }], [])
  assert.match(direct.summary, /оригинал находится в архиве/u)
  assert.deepEqual(direct.summaryTurnIds, ["one"])
  const question = summarizeHearing([{ id: "q", text: "Где находится оригинал?" }], [])
  assert.equal(question.summary, "Что уточнить\nГде находится оригинал?")
  assert.deepEqual(question.summaryTurnIds, ["q"])
  assert.doesNotMatch(summarizeHearing([{ id: "ok", text: "Да." }], []).summary, /мало сведений/u)
})

test("the native protocol combines two preferences into an open decision without a written question", async () => {
  const { findOpenChoices, summarizeHearing } = await import("../../src/meeting/hearing-summary.ts")
  const turns = [
    { id: "pizza", speakerId: "0", text: "Хоч упиццы" },
    { id: "rolls", speakerId: "1", text: "Хочу роллы" },
  ]
  const [choice] = findOpenChoices(turns)
  assert.deepEqual(choice.turnIds, ["pizza", "rolls"])
  assert.equal(choice.question, "Что в итоге закажут участники?")
  const report = summarizeHearing(turns, [])
  assert.match(report.summary, /Участники хотят поесть.*пиццы.*роллы/u)
  assert.doesNotMatch(report.summary, /упиццы|^Хочу роллы/mu)
  assert.deepEqual(report.summaryTurnIds, ["pizza", "rolls"])
  const resolved = [...turns, { id: "decision", speakerId: "0", text: "Договорились, каждый выбрал своё." }]
  assert.deepEqual(findOpenChoices(resolved), [])
  assert.deepEqual(findOpenChoices([turns[0], { ...turns[1], text: "Хочу перенести звонок." }]), [])
})
