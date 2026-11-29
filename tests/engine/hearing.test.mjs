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
  assert.deepEqual(report.summary.map(item => item.turnIds), [[10], [20], [30], [40]])
  assert.match(report.summary[3].text, /передали в 10:00/u)
  assert.doesNotMatch(report.summary.map(item => item.text).join(" "), /11:00/u)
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
  assert.deepEqual(report.summary, [{
    kind: "ходатайство", turnIds: [1], text: "Ответчик — «Прошу отложить заседание.»",
  }])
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

test("a question about a disputed fact can omit a repeated attribution to both sources", async () => {
  const report = await analyzeHearing({ turns: [turns[2], turns[3]], tasks: ["disagreements"] }, async () => ({
    disagreements: [{ turnIds: [30, 40], askTurnIds: [40], question: "Когда передали ключи по словам Говорящего 1 и Говорящего 2?" }],
  }))
  assert.equal(report.disagreements[0].question, "Когда передали ключи?")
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

test("the recap preserves an oral order and its time from the quoted turns", async () => {
  const source = [
    { id: 1, speakerId: "Защитник", role: "защитник", text: "Прошу отложить заседание до 15 мая." },
    { id: 2, speakerId: "Голос", text: "Суд на месте постановил отложить слушание на 12 мая" },
    { id: 3, speakerId: "Голос", text: "в 10 часов 25 минут. Неявившихся лиц известить." },
    { id: 4, speakerId: "Голос", text: "Судебное заседание объявляется закрытым." },
  ]
  const report = await analyzeHearing({ turns: source, tasks: ["summary"] }, async () => ({ summary: [
    { kind: "ходатайство", turnIds: [1], text: "Защитник просил отложить заседание до 15 мая." },
    { kind: "решение суда", turnIds: [2], text: "Суд постановил оставить ходатайство без удовлетворения." },
  ] }))
  assert.deepEqual(report.summary, [
    { kind: "ходатайство", turnIds: [1], text: "Защитник просил отложить заседание до 15 мая." },
    { kind: "решение суда", turnIds: [2, 3],
      text: "Суд на месте постановил отложить слушание на 12 мая в 10 часов 25 минут. Неявившихся лиц известить." },
    { kind: "ход заседания", turnIds: [4], text: "Судебное заседание объявляется закрытым." },
  ])
})

test("an open question or a quoted old decision cannot be reported as the new decision", async () => {
  const source = [
    { id: 1, speakerId: "Судья", role: "судья", text: "Суд рассмотрит вопрос после перерыва." },
    { id: 2, speakerId: "Судья", role: "судья", text: "Ходатайство поступило сегодня?" },
    { id: 3, speakerId: "Защита", role: "защитник", text: "Зачитываю решение другого суда. Суд постановил отказать в иске." },
    { id: 4, speakerId: "Судья", role: "судья", text: "Суд удаляется в совещательную комнату." },
  ]
  const report = await analyzeHearing({ turns: source, tasks: ["summary"] }, async () => ({ summary: [
    { kind: "решение суда", turnIds: [1], text: "Суд отказал в ходатайстве." },
    { kind: "ходатайство", turnIds: [2], text: "Ходатайство поступило сегодня." },
    { kind: "решение суда", turnIds: [3], text: "Суд отказал в иске." },
    { kind: "решение суда", turnIds: [4], text: "Суд удалился в совещательную комнату." },
  ] }))
  assert.deepEqual(report.summary, [
    { kind: "ход заседания", turnIds: [1], text: "Суд рассмотрит вопрос после перерыва." },
    { kind: "объяснения", turnIds: [3], text: "Защита — «Зачитываю решение другого суда. Суд постановил отказать в иске.»" },
    { kind: "ход заседания", turnIds: [4], text: "Суд удалился в совещательную комнату." },
  ])
  assert.equal(report.rejected, 3)
})

test("a date and time split across an unidentified speaker's turns stay linked", async () => {
  const turns = [
    { id: 1, speakerId: "Участник 1", text: "Суд постановил отложить слушание на 12 мая" },
    { id: 2, speakerId: "Участник 1", text: "в 10 часов 25 минут. Неявившихся лиц известить." },
    { id: 3, speakerId: "Участник 2", text: "в 12 часов 45 минут." },
  ]
  const report = await analyzeHearing({ turns, tasks: ["summary"] }, async () => ({ summary: [] }))
  assert.deepEqual(report.summary, [{
    kind: "ход заседания",
    text: "Суд постановил отложить слушание на 12 мая в 10 часов 25 минут. Неявившихся лиц известить.",
    turnIds: [1, 2],
  }])
})

test("an unfinished exchange cannot turn a proposal into an agreement", async () => {
  const input = { tasks: ["summary"], turns: [
    { id: 1, speakerId: "А", text: "Давайте привезём оригинал в четверг?" },
    { id: 2, speakerId: "Б", text: "Если машину дадут… Нет, не обещаю." },
    { id: 3, speakerId: "Б", text: "Уточню доступ к складу завтра." },
  ] }
  const report = await analyzeHearing(input, async () => ({ summary: [{
    kind: "объяснения", text: "Участники договорились привезти оригинал в четверг.", turnIds: [1, 2],
  }] }))
  assert.equal(report.rejected, 1)
  const text = report.summary.map(point => point.text).join("\n")
  assert.doesNotMatch(text, /договорились/u)
  assert.match(text, /четверг/u)
  assert.match(text, /завтра/u)
})

test("the recap retains a marked gap instead of confirming an unreadable detail", async () => {
  const turns = [{ id: 1, speakerId: "А", text: "Подпись на копии… [неразборчиво]." }]
  const report = await analyzeHearing({ turns, tasks: ["summary"] }, async () => ({ summary: [{
    kind: "доказательство", text: "На копии есть подпись.", turnIds: [1],
  }] }))
  assert.equal(report.rejected, 1)
  assert.match(report.summary[0].text, /\[неразборчиво\]/u)
  assert.doesNotMatch(report.summary[0].text, /есть подпись/u)
})

test("receipt counts are checked against what arrived and what the invoice listed", async () => {
  const turns = [{ id: 1, speakerId: "А", text: "В накладной 14 коробок. Я получил восемь, точно." }]
  const summary = text => ({ summary: [{ kind: "объяснения", turnIds: [1], text }] })
  const unsound = await analyzeHearing({ turns, tasks: ["summary"] }, async () =>
    summary("Участник получил в накладной 14 коробок, из них восемь — точно."))
  assert.equal(unsound.rejected, 1)
  assert.match(unsound.summary[0].text, /В накладной 14 коробок. Я получил восемь/u)
  const sound = await analyzeHearing({ turns, tasks: ["summary"] }, async () =>
    summary("В накладной было 14 коробок, а получил он восемь."))
  assert.equal(sound.rejected, 0)
})

test("an empty model reply still yields a short coverage fallback", async () => {
  const phrases = [
    "Подлинник акта находится в городском архиве.",
    "О времени встречи сведений не поступало.",
    "Представитель передал копию квитанции секретарю.",
    "Отправитель назвал номер платежа без даты.",
    "В конце упомянули журнал регистрации.",
  ]
  const turns = phrases.map((text, index) => ({ id: index + 1, speakerId: "Участник 1", text }))
  const report = await analyzeHearing({ turns, tasks: ["summary"] }, async () => ({ summary: [] }))
  assert.equal(report.summary.length, 4)
  assert.ok(report.summary.some(item => item.text.includes("архиве")))
  assert.ok(report.summary.some(item => item.text.includes("журнал регистрации")))
})

test("interrupted long dialogue keeps the opening topic when the model retells only the ending", async () => {
  const start = { id: 1, speakerId: "А", text: "Подлинник акта остался в городском архиве." }
  const fillers = Array.from({ length: 22 }, (_, index) => ({
    id: index + 2, speakerId: "Б", text: "Угу. Подождите секунду. Слышно?",
  }))
  const finish = [
    "Заказ оплатили по квитанции.",
    "Сумму сверят с банковской выпиской.",
    "Подпись на приложении сейчас проверить не удалось.",
    "Журнал пропусков принесут к пятнице.",
    "О времени встречи сообщат завтра.",
  ].map((text, index) => ({ id: index + 24, speakerId: "Б", text }))
  const report = await analyzeHearing({ turns: [start, ...fillers, ...finish], tasks: ["summary"] }, async () => ({
    summary: finish.slice(-3).map(turn => ({ kind: "объяснения", text: turn.text, turnIds: [turn.id] })),
  }))
  assert.match(report.summary[0].text, /подлинник.*архив/iu)
  assert.match(report.summary.at(-1).text, /времени.*завтра/iu)
  assert.ok(report.summary.some(point => /подпись.*не удалось/iu.test(point.text)))
  assert.ok(report.summary.length <= 14)
})

test("the recap recovers quoted testimony from a paragraph that mixed it with a ruling", async () => {
  const source = [
    { id: 1, speakerId: "Эксперт", role: "эксперт", text: "Образец измеряли лабораторным прибором." },
    { id: 2, speakerId: "Судья", role: "судья", text: "Суд приобщает письменное заключение." },
  ]
  const report = await analyzeHearing({ turns: source, tasks: ["summary"] }, async () => ({ summary: [{
    kind: "решение суда", turnIds: [1, 2],
    text: "Эксперт назвал лабораторный прибор. Суд приобщил письменное заключение.",
  }] }))
  assert.deepEqual(report.summary, [
    { kind: "объяснения", turnIds: [1], text: "Эксперт — «Образец измеряли лабораторным прибором.»" },
    { kind: "решение суда", turnIds: [2], text: "Суд приобщает письменное заключение." },
  ])
})

test("the longer recap checks paraphrases and falls back to their literal sources", async () => {
  const source = Array.from({ length: 21 }, (_, index) => ({
    id: index + 1, speakerId: "Свидетель", role: "свидетель", text: "Свидетель ответил на вопросы заседания.",
  }))
  source[0].text = "Я видел только копию, оригинал мне не показывали."
  const report = await analyzeHearing({ turns: source, tasks: ["summary"] }, async (messages, task, opts) => {
    assert.equal(task, "summary")
    if (opts?.binary) {
      assert.match(messages[1].content, /оригинал мне не показывали/u)
      return "0"
    }
    const ids = messages[1].content.split("\n").map(item => JSON.parse(item).id)
    return { summary: ids.includes(1) ? [
      { kind: "показания", turnIds: [1], text: "Свидетель видел оригинал." },
    ] : [] }
  })
  assert.deepEqual(report.summary, [
    { kind: "показания", turnIds: [1], text: "Свидетель — «Я видел только копию, оригинал мне не показывали.»" },
  ])
  assert.equal(report.rejected, 1)
})

test("the recap preserves the stated reason for a restriction instead of inferring a violation", async () => {
  const turn = { id: 1, speakerId: "Подсудимый", role: "подсудимый", text: "Я сообщил о мере пресечения. Подписку я не нарушал." }
  const summarize = text => ({ summary: [{ kind: "объяснения", turnIds: [1], text }] })
  const candidate = "Подсудимый сообщил, что мера пресечения назначена из-за нарушения подписки."
  const report = await analyzeHearing({ turns: [turn], tasks: ["summary"] }, async () => summarize(candidate))
  assert.equal(report.rejected, 1)
  assert.match(report.summary[0].text, /не нарушал/u)
  const explicit = { ...turn, text: "Мера пресечения назначена из-за нарушения подписки." }
  const confirmed = await analyzeHearing({ turns: [explicit], tasks: ["summary"] }, async () => summarize(candidate))
  assert.equal(confirmed.rejected, 0)
  assert.equal(confirmed.summary[0].text, candidate)
})

test("the recap can preserve an actual request and an unavailable record with unknown roles", async () => {
  const source = [
    { id: 1, speakerId: "Голос 1", text: "Ранее судом были направлены два запроса." },
    { id: 2, speakerId: "Голос 2", text: "Представить копию выписки не представляется возможным." },
    { id: 3, speakerId: "Голос 1", text: "Суд направит ещё один запрос." },
  ]
  const report = await analyzeHearing({ turns: source, tasks: ["summary"] }, async () => ({ summary: [] }))
  assert.deepEqual(report.summary.map(item => item.turnIds), [[1], [2]])
  assert.ok(report.summary.every(item => item.kind === "доказательство"))
})

test("unanswered questions are omitted and a statement keeps its source role", async () => {
  const source = [
    { id: 1, speakerId: "Судья", role: "судья", text: "Где вы получили копию?" },
    { id: 2, speakerId: "Свидетель", role: "свидетель", text: "Я её получил в канцелярии." },
    { id: 3, speakerId: "Секретарь", role: "секретарь", text: "Решение ещё не объявлено." },
    { id: 4, speakerId: "Судья", role: "судья", text: "Кто передал заверенную копию?" },
  ]
  const report = await analyzeHearing({ turns: source, tasks: ["summary"] }, async messages => {
    const ids = messages[1].content.split("\n").map(line => JSON.parse(line).id)
    assert.deepEqual(ids, [1, 2, 3])
    return { summary: [
      { kind: "ход заседания", turnIds: [3], text: "Судья сообщает, что решение ещё не объявлено." },
      { kind: "показания", turnIds: [4], text: "Свидетель получил заверенную копию." },
    ] }
  })
  assert.deepEqual(report.summary, [{
    kind: "ход заседания", turnIds: [3], text: "Секретарь сообщает, что решение ещё не объявлено.",
  }])
  assert.equal(report.rejected, 1)
})

test("the separate summary route requests only a summary and returns linked items", async t => {
  const key = "test-summary-".repeat(4)
  const item = { kind: "ход заседания", text: "Судья объявил перерыв.", turnIds: [10] }
  const server = meetingServer({ token: key, inferHearing: async input => {
    assert.deepEqual(input.tasks, ["summary"])
    assert.equal(input.turns[0].id, 10)
    return { summary: [item], disagreements: [], rejected: 0 }
  } })
  await new Promise(resolve => server.listen(0, "127.0.0.1", resolve))
  t.after(() => server.close())
  const endpoint = `http://127.0.0.1:${server.address().port}/v1/hearing/summary`
  const body = JSON.stringify({ turns: [turns[0]], tasks: ["disagreements"] })
  const headers = { "Content-Type": "application/json" }
  assert.equal((await fetch(endpoint, { method: "POST", headers, body })).status, 401)
  const response = await fetch(endpoint, { method: "POST", headers: { ...headers, Authorization: "Bearer " + key }, body })
  assert.equal(response.status, 200)
  assert.deepEqual(await response.json(), { summary: [item], rejected: 0 })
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
  assert.ok(report.summary.some(item => item.turnIds.includes(1)))
  assert.ok(report.summary.some(item => item.turnIds.some(id => id >= 8 && id <= 12)))
  assert.ok(report.summary.some(item => item.turnIds.includes(20)))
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

test("a recorded address and its explicit correction cite the original turns", async () => {
  const addressTurns = [
    { id: 12, speakerId: "Суд", text: "В заявлении указан адрес ответчика, дом 19Б." },
    { id: 13, speakerId: "Суд", text: "В чём ошибка?" },
    { id: 15, speakerId: "Ответчик", text: "В адресе. Дом 19." },
  ]
  const run = text => analyzeHearing({ turns: [...addressTurns.slice(0, 2), { ...addressTurns[2], text }],
    tasks: ["disagreements"] }, async () => ({ disagreements: [] }), { reviewDisagreements: true })
  assert.deepEqual((await run(addressTurns[2].text)).disagreements, [{
    turnIds: [12, 15], askTurnIds: [15], question: "Какой номер дома в указанном адресе верный: 19Б или 19?",
  }])
  assert.deepEqual((await run("В адресе. Дом 19Б.")).disagreements, [])
  assert.deepEqual((await run("Ошиблись в адресе истца. Дом 19.")).disagreements, [])
  assert.deepEqual((await run("В адресе дом 19?")).disagreements, [])
  assert.deepEqual((await run("У меня также есть дача, дом 19.")).disagreements, [])
})

test("Latin and Cyrillic spellings of the same house suffix do not create two addresses", async () => {
  const report = await analyzeHearing({ tasks: ["disagreements"], turns: [
    { id: 1, speakerId: "А", text: "В анкете указан дом 17A." },
    { id: 2, speakerId: "Б", text: "Ошибка в индексе. В адресе дом 17А." },
  ] }, async () => ({ disagreements: [
    { turnIds: [1, 2], askTurnIds: [2], question: "Какой номер дома в анкете?" },
  ] }))
  assert.deepEqual(report.disagreements, [])
})

test("a receipt question checks whether and when the paper copy actually arrived", async () => {
  const receiptTurns = [
    { id: 1, speakerId: "Участник", text: "Повестку не получал, пришло только СМС." },
    { id: 2, speakerId: "Суд", text: "Есть расписка о вручении бумажной повестки.", role: "судья" },
  ]
  const ask = "Какой формат повестки указан в расписке?"
  const complete = async (_messages, _task, options) => options?.binary ? "1" : { disagreements: [
    { turnIds: [1, 2], askTurnIds: [1], question: ask },
  ] }
  const run = async turns => (await analyzeHearing({ turns, tasks: ["disagreements"] },
    complete, { reviewDisagreements: true })).disagreements[0]
  assert.deepEqual(await run(receiptTurns), { turnIds: [1, 2], askTurnIds: [1],
    question: "Получали ли вы бумажную копию этого документа помимо СМС и, если получали, когда?" })
  assert.equal((await run([receiptTurns[0], { ...receiptTurns[1], text: "Есть расписка о вручении бумажного решения." }])).question, ask)
})

test("bounds and exact numbers are compared without mixing units or subjects", async () => {
  const complete = async () => ({ disagreements: [
    { turnIds: [1, 2], askTurnIds: [1], question: "Какое количество указано?" },
  ] })
  const run = async (left, right) => (await analyzeHearing({ tasks: ["disagreements"], turns: [
    { id: 1, speakerId: "А", text: left }, { id: 2, speakerId: "Б", text: right },
  ] }, complete)).disagreements.length
  assert.equal(await run("Передали не менее 3 копий.", "Передали 4 копии."), 0)
  assert.equal(await run("В грузе не более 20 килограммов.", "В грузе 18 килограммов."), 0)
  assert.equal(await run("Передали не менее 3 копий.", "Передали 2 копии."), 1)
  assert.equal(await run("В грузе не более 20 килограммов.", "В грузе 24 килограмма."), 1)
  assert.equal(await run("Передали не менее 3 копий.", "Передали 4 папки."), 1)
  assert.equal(await run("У первого участника не более 3 копий.", "У первого 2 копии, у второго 1."), 1)
})

test("availability while discussing dates is not treated as conflicting testimony", async () => {
  const first = { id: 1, speakerId: "А", text: "На вторник в десять все могут." }
  const second = { id: 2, speakerId: "Б", text: "В среду мы не сможем." }
  const run = async (left, right, question) => (await analyzeHearing({ tasks: ["disagreements"], turns: [left, right] },
    async () => ({ disagreements: [{ turnIds: [1, 2], askTurnIds: [2], question }] }))).disagreements
  assert.deepEqual(await run(first, second, "Кто не сможет в среду?"), [])
  assert.equal((await run({ ...first, text: "Был на заседании во вторник." },
    { ...second, text: "На заседании во вторник его не было." }, "Был ли он на заседании во вторник?")).length, 1)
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
