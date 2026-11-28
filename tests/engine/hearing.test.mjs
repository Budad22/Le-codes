import assert from "node:assert/strict"
import { test } from "node:test"
import { analyzeHearing, extractHearingSummary, hearingInput } from "../../engine/hearing/analysis.mjs"
import { hearingInference, meetingServer } from "../../engine/remote/meeting-server.mjs"
import { questionsForReview } from "./local-model/web/meeting-questions.mjs"

const turns = [
  { id: 10, speakerId: "Председательствующий", role: "судья", text: "Объявляю перерыв." },
  { id: 20, speakerId: "Первая сторона", role: "истец", text: "Прошу вызвать свидетеля." },
  { id: 30, speakerId: "Вторая сторона", role: "ответчик", text: "Ходатайство нужно удовлетворить." },
  { id: 40, speakerId: "Допрошенный гражданин", role: "свидетель", text: "Ключи передали в 10:00.", startMs: 3000 },
  { id: 50, speakerId: "Допрошенный гражданин", role: "свидетель", text: "Ключи передали после обеда.", startMs: 5000 },
]

test("one hearing recap and a question to a single person with two separate cited turns", async () => {
  const report = await analyzeHearing({ turns }, async (messages, task) => {
    assert.doesNotMatch(messages[1].content, /Допрошенный гражданин/u)
    assert.match(messages[1].content, /"speaker":"Говорящий 4","role":"свидетель"/u)
    if (task === "summary") return { summary: [
      { kind: "ходатайство", turnIds: [20], text: "Истец просил вызвать свидетеля." },
      { kind: "решение суда", turnIds: [30], text: "Суд удовлетворил ходатайство." },
      { kind: "ход заседания", turnIds: [10], text: "Судья объявил перерыв." },
      { kind: "показания", turnIds: [40], text: "Ключи передали в 11:00." },
    ] }
    return { disagreements: [
      { turnIds: [50, 40], askTurnIds: [50, 40], question: "В какое время передали ключи?" },
      { turnIds: [40, 50], askTurnIds: [20], question: "В какое время передали ключи?" },
      { turnIds: [40, 50], askTurnIds: [40], question: "В 23:00?" },
      { turnIds: [40, 40], askTurnIds: [40], question: "В какое время передали ключи?" },
    ] }
  })
  assert.deepEqual(report.summary.map(item => item.turnIds), [[10], [20]])
  assert.equal(report.rejected, 5)
  assert.deepEqual(report.disagreements, [{ turnIds: [40, 50], askTurnIds: [50], question: "В какое время передали ключи?" }])
  const review = questionsForReview(turns, { ...report, revision: 3 })
  assert.deepEqual(review.questions[0].addressees, [turns[3].speakerId])
  assert.deepEqual(review.questions[0].evidence.map(turn => turn.startMs), [3000, 5000])
  assert.equal(review.questions[0].closed, false)
})

test("hearing input rejects duplicate turn IDs and unknown requested tasks", () => {
  assert.throws(() => hearingInput({ turns: [turns[0], turns[0]] }), /номера/u)
  assert.throws(() => hearingInput({ turns, tasks: ["question"] }), /summary/u)
})

test("quoted proposals and pure questions cannot become rulings or disagreement evidence", async () => {
  const report = await analyzeHearing({ turns: [
    { id: 1, speakerId: "Сторона", role: "ответчик", text: "Прошу отложить заседание." },
    { id: 2, speakerId: "Судья", role: "судья", text: "Вы просите отложить заседание?" },
    { id: 3, speakerId: "Свидетель", role: "свидетель", text: "Я приехал утром." },
  ] }, async (_messages, task) => task === "summary" ? {
    summary: [{ kind: "ход заседания", turnIds: [1, 2], text: "Суд отложил заседание." }],
  } : {
    disagreements: [{ turnIds: [2, 3], askTurnIds: [3], question: "Когда вы приехали?" }],
  })
  assert.equal(report.rejected, 2)
  assert.deepEqual(report.summary, [])
  assert.deepEqual(report.disagreements, [])
})

test("speaker references can be inflected and cannot name a person outside the cited pair", async () => {
  const report = await analyzeHearing({ turns, tasks: ["disagreements"] }, async () => ({ disagreements: [
    { turnIds: [40, 50], askTurnIds: [50], question: "Когда передали ключи по словам Говорящего 4?" },
    { turnIds: [40, 50], askTurnIds: [50], question: "Когда передали ключи по словам Говорящего 3?" },
  ] }))
  assert.equal(report.rejected, 1)
  assert.match(report.disagreements[0].question, /Допрошенный гражданин/u)
})

test("the offline hearing recap attributes requests and confirmed orders to their source", () => {
  const recap = extractHearingSummary([
    { id: 1, speakerId: "Защитник", role: "защитник", text: "Прошу отложить заседание." },
    { id: 2, speakerId: "Судья", role: "судья", text: "Вы просите отложить заседание?" },
    { id: 3, speakerId: "Судья", role: "судья", text: "Суд постановил отказать в отложении." },
    { id: 4, speakerId: "Второй голос", text: "Продолжение следует..." },
    { id: 5, speakerId: "Судья", role: "судья", text: "В протоколе указано, что другой суд решил этот вопрос." },
  ], 3)
  assert.deepEqual(recap.summary.map(item => [item.kind, item.turnIds[0]]), [
    ["ходатайство", 1], ["решение суда", 3], ["объяснения", 5],
  ])
  assert.equal(recap.revision, 3)
})

test("a long hearing keeps a short timeline and can revisit an earlier topic", async () => {
  const transcript = Array.from({ length: 20 }, (_, index) => ({ id: index + 1, speakerId: "Свидетель",
    role: "свидетель", text: "Суд заслушал подробности. ".repeat(30) }))
  transcript[0].text = "Квитанция о залоге подписана вечером."
  transcript.at(-1).text = "Квитанция о залоге подписана утром."
  const report = await analyzeHearing({ turns: transcript }, async (messages, task) => {
    const ids = messages[1].content.split("\n").map(line => JSON.parse(line).id)
    if (task === "summary") return { summary: ids.map(id => ({ kind: "показания", text: "Свидетель дал пояснение.", turnIds: [id] })) }
    return { disagreements: ids.includes(1) && ids.includes(20) ?
      [{ turnIds: [1, 20], askTurnIds: [20], question: "Когда подписали квитанцию о залоге?" }] : [] }
  })
  assert.equal(report.summary.length, 14)
  assert.deepEqual(report.disagreements.map(item => item.turnIds), [[1, 20]])
})

test("optional verification can remove a suggestion but cannot introduce a new pair", async () => {
  let calls = 0
  const report = await analyzeHearing({ turns, tasks: ["disagreements"] }, async (messages, _task, options) => {
    calls++
    if (calls === 1) return { disagreements: [
      { turnIds: [20, 30], askTurnIds: [20], question: "О каком ходатайстве идёт речь?" },
      { turnIds: [40, 50], askTurnIds: [50], question: "Когда передали ключи?" },
    ] }
    assert.equal(options.binary, true)
    if (messages[1].content.includes("Прошу вызвать свидетеля.") && messages[1].content.includes("Ходатайство нужно удовлетворить.")) return "0"
    assert.match(messages[1].content, /Ключи передали в 10:00\.[\s\S]+Ключи передали после обеда\./u)
    return "1"
  }, { reviewDisagreements: true })
  assert.equal(calls, 3)
  assert.deepEqual(report.disagreements.map(card => card.turnIds), [[40, 50]])
})

test("the hearing HTTP route uses the requested model and keeps the original evidence IDs", async t => {
  const calls = []
  const inferHearing = hearingInference({ summaryUpstream: "http://127.0.0.1:18080",
    disagreementUpstream: "http://127.0.0.1:18081", adapterIds: { disagreements: 1 }, reviewDisagreements: true,
    fetchImpl: async (url, request) => {
      assert.equal(url.href, "http://127.0.0.1:18081/v1/chat/completions")
      const payload = JSON.parse(request.body)
      if (payload.grammar) {
        calls.push("review")
        assert.equal(payload.grammar, 'root ::= "0" | "1"')
        assert.equal(payload.lora, undefined)
        return Response.json({ choices: [{ finish_reason: "stop", message: { content: "1" } }] })
      }
      calls.push("suggest")
      assert.deepEqual(payload.lora, [{ id: 1, scale: 1 }])
      return Response.json({ choices: [{ finish_reason: "stop", message: { content: JSON.stringify({
        disagreements: [{ turnIds: [40, 50], askTurnIds: [50], question: "О какой передаче ключей вы говорите?" }],
      }) } }] })
    },
  })
  const token = "test-token-".repeat(5)
  const server = meetingServer({ token, inferHearing })
  await new Promise(resolve => server.listen(0, "127.0.0.1", resolve))
  t.after(() => server.close())
  const endpoint = `http://127.0.0.1:${server.address().port}/v1/hearing/analysis`
  const response = await fetch(endpoint, { method: "POST", headers: { "Content-Type": "application/json",
    Authorization: "Bearer " + token }, body: JSON.stringify({ turns, tasks: ["disagreements"] }) })
  assert.equal(response.status, 200)
  assert.deepEqual(await response.json(), { summary: [], rejected: 0, disagreements: [
    { turnIds: [40, 50], askTurnIds: [50], question: "О какой передаче ключей вы говорите?" },
  ] })
  assert.deepEqual(calls, ["suggest", "review"])
})
