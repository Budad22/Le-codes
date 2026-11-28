import test from "node:test"
import assert from "node:assert/strict"
import { analyze } from "../../engine/expectations/meeting.mjs"

test("selected evidence keeps original IDs, qualifiers and complete source text", async () => {
  const turns = [
    { id: 21, speakerId: "Ира", text: "Отправлю не раньше среды." },
    { id: 35, speakerId: "Лена", text: "Крайний срок во вторник." },
  ]
  const stages = []
  const report = await analyze(turns, 4, async (_, { format }) => {
    stages.push(format)
    if (format === "select") return JSON.stringify({ issues: [[2, 1, "срок"], [1, 2, "срок"]] })
    return JSON.stringify({ left: "среды", right: "в пятницу", question: "Какой крайний срок?" })
  }, { selector: true })
  assert.deepEqual(stages, ["select", "spans"])
  assert.deepEqual(report.candidates[0].turnIds, [21, 35])
  assert.match(report.candidates[0].explanation, /не раньше среды/)
  assert.match(report.candidates[0].explanation, /Крайний срок во вторник/)
  assert.deepEqual(report.candidates[0].evidence, turns)
})

test("short quotes preserve uncertainty and conditions from the same sentence", async () => {
  const turns = [{ id: 1, speakerId: "А", text: "Скидка уже есть. Вряд ли он будет дешевле." },
    { id: 2, speakerId: "Б", text: "Цена снизится, если соберём группу. Проверю завтра." }]
  const report = await analyze(turns, 1, async (_, { format }) => format === "select"
    ? '{"issues":[[1,2,"стоимость"]]}'
    : JSON.stringify({ left: "будет дешевле", right: "Цена снизится" }), { selector: true })
  assert.equal(report.candidates[0].explanation,
    "А — «Вряд ли он будет дешевле.», Б — «Цена снизится, если соберём группу.».")
})

test("a negation split across overlapping voices is unsuitable as independent evidence", async () => {
  const { attribute } = await import("./local-model/web/public/recognize-ru.mjs")
  const words = [{ text: "не", start: .40, end: .45, posteriorSum: 2 },
    { text: "буду", start: .55, end: .65, posteriorSum: 4 }]
  const segments = [{ speaker: 0, start: 0, end: .49 }, { speaker: 1, start: .38, end: 1 }]
  const turns = attribute(words, segments, 1)
  assert.deepEqual(turns.map(t => t.splitNegation), [true, true])
  const report = await analyze(turns, 1, async (_, { format }) => {
    assert.equal(format, "select")
    return '{"issues":[[1,2,"результат"]]}'
  }, { selector: true })
  assert.deepEqual(report.candidates, [])
})

test("the verifier checks a pair once and drops compatible positions before drafting a card", async () => {
  const turns = [{ id: 11, speakerId: "А", text: "Вся партия стоит тысячу." },
    { id: 24, speakerId: "Б", text: "За половину берут пятьсот." }]
  const stages = []
  const report = await analyze(turns, 1, async (messages, { format }) => {
    stages.push(format)
    if (format === "select") return '{"issues":[[1,2,"стоимость"],[1,2,"количество"]]}'
    assert.match(messages[1].content, /Проверь реплики 1 и 2\./)
    return "0"
  }, { selector: true, verifier: true })
  assert.deepEqual(stages, ["select", "pair"])
  assert.deepEqual(report.candidates, [])
})

test("an earlier disagreement keeps both positions and the turn that settled it", async () => {
  const { meetingText } = await import("./local-model/web/meeting-export.mjs")
  const turns = [
    { id: 8, speakerId: "Л", text: "Давай встретимся в музее." },
    { id: 19, speakerId: "К", text: "Я хочу встретиться в библиотеке." },
    { id: 24, speakerId: "Л", text: "Согласна, встречаемся в библиотеке." },
  ]
  const answer = async (_, { format }) => {
    if (format === "select") return '{"issues":[[1,2,"место"]]}'
    if (format === "resolution") return "1"
    return '{"left":"в музее","right":"в библиотеке"}'
  }
  const decision = await analyze(turns, 1, answer, {selector: true, includeResolved: true})
  assert.equal(decision.candidates.length, 0)
  assert.deepEqual(decision.resolved[0].turnIds, [8, 19])
  assert.equal(decision.resolved[0].agreement.id, 24)
  assert.match(meetingText(turns, 1, decision), /Явные согласования\n\[8, 19, 24\].*в библиотеке/u)
  const unrelated = await analyze(turns, 1, (m, o) => o.format === "resolution" ? "0" : answer(m, o),
    {selector: true, includeResolved: true})
  assert.equal(unrelated.resolved.length, 0)
  assert.equal(unrelated.candidates.length, 1)
})

test("the optional topic verifier can correct and coalesce proposed topics for one pair", async () => {
  const turns = [{id: 5, speakerId: "А", text: "В помещении оплату принимают только наличными."},
    {id: 12, speakerId: "Б", text: "Касса принимает только карты."}]
  const stages = []
  const report = await analyze(turns, 2, async (_, {format}) => {
    stages.push(format)
    if (format === "select") return '{"issues":[[1,2,"стоимость"],[1,2,"способ"]]}'
    if (format === "topicPair") return "7"
    return "{}"
  }, {selector: true, topicVerifier: true})
  assert.deepEqual(stages, ["select","topicPair","topicPair","spans"])
  assert.deepEqual(report.candidates.map(c => [c.topic,c.turnIds]), [["способ",[5,12]]])
})

test("a confirmation of an echoed alternative can resolve a disagreement mid-conversation", async () => {
  const turns = [
    { id: 1, speakerId: "А", text: "Предлагаю у входа." },
    { id: 2, speakerId: "Б", text: "Давайте у кассы." },
    { id: 3, speakerId: "А", text: "У кассы?" },
    { id: 4, speakerId: "Б", text: "Верно." },
    { id: 5, speakerId: "А", text: "Кто возьмёт билеты?" },
  ]
  const complete = async (messages, {format}) => {
    if (format === "select") return messages[1].content.includes("У кассы?") ?
      '{"issues":[]}' : '{"issues":[[1,2,"место"]]}'
    if (format === "resolution") return "1"
    return '{}'
  }
  const report = await analyze(turns, 1, complete, {selector: true, includeResolved: true})
  assert.deepEqual(report.resolved.map(card => [card.turnIds, card.agreement.id]), [[[1, 2], 4]])
  turns[2].text = "Вы уже взяли билеты?"
  assert.deepEqual((await analyze(turns, 2, complete, {selector: true, includeResolved: true})).resolved
    .filter(card => card.agreement.id === 4), [])
})

test("agreeing about an incidental count leaves the original price dispute open", async () => {
  const turns = [
    { id: 1, speakerId: "А", text: "Вчера касса показала 8400." },
    { id: 2, speakerId: "Б", text: "Я насчитал за вчера 6900." },
    { id: 3, speakerId: "А", text: "Проверим разбивку. В среду две заявки онлайн, три заявки лично." },
    { id: 4, speakerId: "Б", text: "Три лично, две онлайн." },
  ]
  const answer = async (_, {format}) => format === "select" ? '{"issues":[[1,2,"стоимость"]]}' :
    format === "resolution" ? "1" : '{}'
  const result = await analyze(turns, 1, answer, {selector: true, includeResolved: true})
  assert.deepEqual(result.resolved, [])
  assert.deepEqual(result.candidates.map(c => c.turnIds), [[1, 2]])
})

test("opposite estimates only nominate evidence and the pair verifier can reject it", async () => {
  const turns = [{ id: 10, speakerId: "A", text: "Напор в трубе слишком высокий." },
    { id: 22, speakerId: "Б", text: "Думаю, напор уже низкий." }]
  for (const decision of ["0","3"]) {
    const report = await analyze(turns, 1, async (_, {format}) => {
      if (format === "select") return '{"issues":[]}'
      if (format === "topicPair") return decision
      return "{}"
    }, {selector:true, topicVerifier:true, nearby:true})
    assert.deepEqual(report.candidates.map(c => c.turnIds), decision === "3" ? [[10,22]] : [])
  }
})

test("quoted actions retain a refusal or prohibition and the question cannot add an unsupported price", async () => {
  const turns = [
    {id: 1, speakerId: "А", text: "Я не буду сейчас покупать материалы."},
    {id: 2, speakerId: "Б", text: "Покупку откладывать нельзя."},
  ]
  const result = await analyze(turns, 1, async (_, {format}) => format === "select"
    ? '{"issues":[[1,2,"срок"]]}'
    : JSON.stringify({left: "покупать материалы", right: "Покупку откладывать",
      question: "Купите за 1500 рублей?"}), {selector: true})
  assert.match(result.candidates[0].explanation, /не буду сейчас покупать материалы/)
  assert.match(result.candidates[0].explanation, /Покупку откладывать нельзя/)
  assert.doesNotMatch(result.candidates[0].question, /1500/)
})
