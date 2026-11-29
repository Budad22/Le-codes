import assert from "node:assert/strict"
import test from "node:test"
import { reviewDialogue } from "../../engine/hearing/dialogue-review.mjs"

test("the model protocol retries unsupported facts and keeps only linked clarification questions", async () => {
  const turns = [
    { id: 1, speakerId: "А", text: "Хоч упиццы" },
    { id: 2, speakerId: "Б", text: "Хочу роллы" },
  ]
  let attempts = 0
  const report = await reviewDialogue(turns, async messages => {
    assert.deepEqual(JSON.parse(messages[1].content.split("\n")[0]).turns, turns)
    if (++attempts === 1) return JSON.stringify({ summary: "Заказали 3 пиццы.", questions: [] })
    return JSON.stringify({
      summary: "Участники хотят поесть. Один предпочитает пиццу, другой — роллы.",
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
      return JSON.stringify({
        summary: "Обсудили место встречи и список участников. Выбрали встречу у станции.",
        questions: [],
      })
    }
    const { id, text } = material.turns[0]
    seen.push(...material.turns.map(turn => turn.id))
    return JSON.stringify({ summary: text.split(".")[0] + ".", questions: id === 1
      ? [{ text: "Где встретятся участники?", turnIds: [1] }] : [] })
  })
  assert.deepEqual(seen, [1, 2, 3])
  assert.match(report.summary, /список участников.*у станции/u)
  assert.deepEqual(report.questions, [])
})

test("known participant labels do not count as factual numbers in a resolved choice", async () => {
  const turns = [
    { id: 1, speakerId: "Участник 1", text: "Давайте в парке или у станции." },
    { id: 2, speakerId: "Участник 2", text: "Лучше у станции." },
    { id: 3, speakerId: "Участник 1", text: "Согласен, у станции." },
  ]
  const summary = "Участник 1 согласился с предложением участника 2 встретиться у станции."
  const report = await reviewDialogue(turns, async () => JSON.stringify({ summary, questions: [] }))
  assert.deepEqual(report, { summary, questions: [] })
})

test("a correction supersedes the old statement while keeping its evidence link", async () => {
  const turn = { id: 5, speakerId: "Участник 1", text: "Я сказал восемь тысяч. Оговорился, шесть тысяч по квитанции." }
  const result = await reviewDialogue([turn], async messages => {
    const { turns } = JSON.parse(messages[1].content.split("\n")[0])
    assert.deepEqual(turns, [{ ...turn, text: "шесть тысяч по квитанции." }])
    return JSON.stringify({ summary: "Указана сумма по квитанции — шесть тысяч.", questions: [] })
  })
  assert.match(result.summary, /шесть тысяч/u)
})

test("connection checks are skipped without dropping meaningful neighboring speech", async () => {
  const turns = [
    { id: 1, speakerId: "А", text: "Так, секунду. Подождите, меня слышно?" },
    { id: 2, speakerId: "Б", text: "Меня слышно? Подлинник находится в архиве." },
  ]
  const report = await reviewDialogue(turns, async messages => {
    assert.deepEqual(JSON.parse(messages[1].content.split("\n")[0]).turns,
      [{ ...turns[1], text: "Подлинник находится в архиве." }])
    return JSON.stringify({ summary: "Подтвердили, что подлинник находится в архиве.", questions: [] })
  })
  assert.match(report.summary, /архиве/u)
})
