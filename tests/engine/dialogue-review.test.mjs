import assert from "node:assert/strict"
import test from "node:test"
import { reviewDialogue } from "../../engine/hearing/dialogue-review.mjs"

function output(text, turnIds, questions = []) {
  return JSON.stringify({ points: [{ text, turnIds }], questions })
}

test("a delayed decision clears a stale model question even when it cites the answer", async () => {
  const turns = ["Кому передать ключи от мастерской?", "Заявку отправили.",
    "Кому передадим ключи от мастерской, пока не решили."].map((text, i) => ({ id: i + 1, speakerId: "А", text }))
  const open = await reviewDialogue(turns, async () => output("Участники обсуждали передачу ключей.", [1, 3]))
  assert.deepEqual(open.questions, [{ text: turns[0].text, turnIds: [1, 3] }])
  turns.push({ id: 4, speakerId: "Б", text: "Решили передать ключи от мастерской дежурному." })
  const closed = await reviewDialogue(turns, async () => output("Ключи передадут дежурному.", [4],
    [{ text: "В какое время дежурный получил ключи?", turnIds: [4] }]))
  assert.deepEqual(closed.questions, [])
})

test("the same witness naming different weekdays leaves the date open", async () => {
  const turns = [
    { id: 1, speakerId: "А", text: "Я получил документы в понедельник." },
    { id: 2, speakerId: "А", text: "Документы я получил в среду." },
  ]
  const review = await reviewDialogue(turns, async () => assert.fail("The cited statements fully determine the discrepancy"))
  assert.match(review.summary, /в понедельник.*в среду/u)
  assert.deepEqual(review.questions, [{ text: "В какой день были получены документы?", turnIds: [1, 2] }])
  const correction = await reviewDialogue([turns[0], { ...turns[1], text: "Поправлюсь, документы я получил в среду." }],
    async () => output("Документы получены в среду.", [2]))
  assert.deepEqual(correction.questions, [])
})

test("the model protocol retries unsupported facts and keeps only linked clarification questions", async () => {
  const turns = [
    { id: 1, speakerId: "А", text: "Хоч упиццы" },
    { id: 2, speakerId: "Б", text: "Хочу роллы" },
  ]
  let attempts = 0
  const report = await reviewDialogue(turns, async messages => {
    assert.deepEqual(JSON.parse(messages[1].content.split("\n")[0]).turns, turns)
    if (++attempts === 1) return output("Заказали 3 пиццы.", [1, 2])
    return JSON.stringify({
      points: [{ text: "Участники хотят поесть. Один предпочитает пиццу, другой — роллы.", turnIds: [1, 2] }],
      questions: [
        { text: "Что закажут участники?", turnIds: [2, 1] },
        { text: "Когда выбрали доставку?", turnIds: [1, 4] },
        { text: "Что закажут участники?", turnIds: [1, 2] },
      ],
    })
  })
  assert.equal(attempts, 2)
  assert.deepEqual(report.questions, [{ text: "Что закажут участники?", turnIds: [1, 2] }])
  assert.match(report.summary, /пиццу.*роллы/u)
  assert.deepEqual(report.summaryPoints[0].turnIds, [1, 2])
})

test("long dialogues cover every window and drop questions closed in a later window", async () => {
  const turns = [
    { id: 1, speakerId: "А", text: "Выбираем место. ".repeat(340) },
    { id: 2, speakerId: "Б", text: "Обсудили список участников. ".repeat(200) },
    { id: 3, speakerId: "А", text: "Договорились встретиться у станции. ".repeat(150) },
  ]
  const seen = []
  const report = await reviewDialogue(turns, async messages => {
    const material = JSON.parse(messages[1].content.split("\n")[0])
    if (material.parts) {
      assert.equal(material.parts.length, 3)
      assert.equal(material.parts[0].questions.length, 1)
      return JSON.stringify({ points: [
        { text: "Обсудили место встречи и список участников.", turnIds: [1, 2] },
        { text: "Выбрали встречу у станции.", turnIds: [3] },
      ], questions: [] })
    }
    const { id, text } = material.turns[0]
    seen.push(...material.turns.map(turn => turn.id))
    return JSON.stringify({ points: [{ text: text.split(".")[0] + ".", turnIds: [id] }], questions: id === 1
      ? [{ text: "Где встретятся участники?", turnIds: [1] }] : [] })
  })
  assert.deepEqual(seen, [1, 2, 3])
  assert.match(report.summary, /список участников.*у станции/su)
  assert.deepEqual(report.questions, [])
})

test("known participant labels do not count as factual numbers in a resolved choice", async () => {
  const turns = [
    { id: 1, speakerId: "Участник 1", text: "Давайте в парке или у станции." },
    { id: 2, speakerId: "Участник 2", text: "Лучше у станции." },
    { id: 3, speakerId: "Участник 1", text: "Согласен, у станции." },
  ]
  const summary = "Участник 1 согласился с предложением участника 2 встретиться у станции."
  const review = await reviewDialogue(turns, async () => output(summary, [2, 3]))
  assert.deepEqual(review, { summary, summaryPoints: [{ text: summary, turnIds: [2, 3] }], questions: [] })
})

test("a blocked plan with an unconfirmed alternative receives a separately grounded question", async () => {
  const turns = [
    { id: 1, speakerId: "А", text: "Отправим документы в понедельник." },
    { id: 2, speakerId: "Б", text: "В понедельник не получится. Сможем во вторник." },
  ]
  const summary = "Отправку в понедельник отклонили, предложили вторник."
  const question = { text: "Подтвердили ли отправку во вторник?", turnIds: [1, 2] }
  const report = await reviewDialogue(turns, async (messages, schema) => {
    if (!schema) return output(summary, [1, 2])
    assert.deepEqual(schema.required, ["questions"])
    assert.deepEqual(JSON.parse(messages[1].content), { focus: [turns[1]], context: turns })
    return JSON.stringify({ questions: [{ text: "Что ещё решили?", turnIds: [1] }, question] })
  })
  assert.deepEqual(report.summaryPoints, [{ text: summary, turnIds: [1, 2] }])
  assert.deepEqual(report.questions, [question])
})

test("an explicitly confirmed schedule closes the matching date question and keeps other questions", async () => {
  const turns = [
    { id: 1, speakerId: "А", text: "Хотели забрать архив в четверг." },
    { id: 2, speakerId: "Б", text: "Машины не будет. Сможем забрать архив в среду." },
    { id: 3, speakerId: "А", text: "Подтверждаю, забираем архив в среду." },
  ]
  const dateQuestion = { text: "Принято ли изменение плана на забор архива в среду?", turnIds: [2] }
  const otherQuestion = { text: "Кто заберёт архив в среду?", turnIds: [2, 3] }
  const result = await reviewDialogue(turns, async () => output("Архив заберут в среду.", [2, 3],
    [dateQuestion, otherQuestion]))
  assert.deepEqual(result.questions, [otherQuestion])
  turns[2].text = "Подтверждаю, забираем архив в среду, если будет машина."
  const conditional = await reviewDialogue(turns, async () => output("Архив заберут при наличии машины.", [2, 3],
    [dateQuestion]))
  assert.deepEqual(conditional.questions, [dateQuestion])
})

test("a correction supersedes the old statement while keeping its evidence link", async () => {
  const turn = { id: 5, speakerId: "Участник 1", text: "Я сказал восемь тысяч. Оговорился, шесть тысяч по квитанции." }
  const result = await reviewDialogue([turn], async messages => {
    const { turns } = JSON.parse(messages[1].content.split("\n")[0])
    assert.deepEqual(turns, [{ ...turn, text: "шесть тысяч по квитанции." }])
    return output("Указана сумма по квитанции — шесть тысяч.", [5])
  })
  assert.match(result.summary, /шесть тысяч/u)
})

test("connection checks are skipped without dropping meaningful neighboring speech", async () => {
  const turns = [
    { id: 1, speakerId: "А", text: "Так, секунду. Подождите, меня слышно?" },
    { id: 2, speakerId: "Б", text: "Меня слышно? Подлинник находится в архиве." },
  ]
  const review = await reviewDialogue(turns, async messages => {
    assert.deepEqual(JSON.parse(messages[1].content.split("\n")[0]).turns,
      [{ ...turns[1], text: "Подлинник находится в архиве." }])
    return output("Подтвердили, что подлинник находится в архиве.", [2])
  })
  assert.match(review.summary, /архиве/u)
})

test("the summary rejects citations to missing or unrelated-number sources", async () => {
  const source = [
    { id: 1, speakerId: "А", text: "Поступило 6 коробок." },
    { id: 2, speakerId: "Б", text: "Я проверил журнал." },
  ]
  await assert.rejects(reviewDialogue(source, async () => output("Поступление 6 коробок подтвердили.", [2])),
    /Invalid summary sources/u)
})

test("distant statements on separate topics receive separate evidence links", async () => {
  const source = [
    { id: 1, speakerId: "А", text: "Подлинник акта нашли в архиве." },
    { id: 67, speakerId: "Б", text: "Надо проверить акт приёмки, не сходится количество коробок." },
    { id: 133, speakerId: "А", text: "Завтра передадут ключ от склада." },
  ]
  let attempts = 0
  const review = await reviewDialogue(source, async () => {
    if (++attempts === 1) return output("В архиве хранился оригинал акта. Сверят приёмку и передадут ключ.", [1, 67, 133])
    return JSON.stringify({
      points: [
        { text: "В архиве нашли подлинный акт.", turnIds: [1] },
        { text: "Из-за расхождения в количестве коробок проверят акт приёмки.", turnIds: [67] },
        { text: "Передача ключа от склада назначена на завтра.", turnIds: [133] },
      ],
      questions: [{ text: "Сколько коробок указано в акте приёмки?", turnIds: [67] }],
    })
  })
  assert.equal(attempts, 2)
  assert.deepEqual(review.summaryPoints.map(point => point.turnIds), [[1], [67], [133]])
})
