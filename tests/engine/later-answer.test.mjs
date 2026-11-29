import assert from "node:assert/strict"
import test from "node:test"
import { hasLaterAnswer } from "../../src/meeting/later-answer.ts"
import { findOpenChoices } from "../../src/meeting/hearing-summary.ts"

function transcript(lines) {
  return lines.map((text, i) => ({ id: String(i + 1), speakerId: String(i % 2), text }))
}

test("one day's receipt cannot settle a question about daily variation", () => {
  const question = "Как менялась сумма ежедневных пополнений?"
  const lines = ["Сколько вносили каждый день?", "Каждый раз по-разному.", "10 марта на счёт внесли 500 рублей."]
  assert.equal(hasLaterAnswer(transcript(lines), ["1", "2"], question), false)
  lines.push("По выписке ежедневно вносили от 200 до 800 рублей.")
  assert.equal(hasLaterAnswer(transcript(lines), ["2", "1"], question), true)
})

test("an order price stays open through a conditional offer and a separate expense", () => {
  const question = "Сколько стоит заказ на ремонт кресла?"
  const lines = [question, "По смете пока не знаю.", "За доставку кресла уплатили 500 рублей.",
    "Если согласуют заказ, на ремонт кресла выделят 1800 рублей."]
  assert.equal(hasLaterAnswer(transcript(lines), ["1", "2"], question), false)
  lines.push("Стоимость заказа на ремонт кресла по договору 1600 рублей.")
  assert.equal(hasLaterAnswer(transcript(lines), ["1", "2"], question), true)
})

test("meal preferences survive a digression and an answer about another order", () => {
  const lines = ["Предпочитаю салат.", "Письмо доставлено.", "Я проверил почту.", "А я суп.",
    "Договорились, берём бумагу для принтера."]
  assert.deepEqual(findOpenChoices(transcript(lines)).map(choice => choice.turnIds), [["1", "4"]])
  lines.push("В итоге заказали суп на двоих.")
  assert.deepEqual(findOpenChoices(transcript(lines)), [])
})

test("a dated correction resolves only the relevant shipment", () => {
  const lines = ["Груз забрали 12 марта.", "Груз забрали 14 марта.", "Проверил, 14 марта подписали смету.",
    "По журналу 14 марта груз осмотрели."]
  const question = "Какая дата подтверждается документами?"
  assert.equal(hasLaterAnswer(transcript(lines), ["1", "2"], question), false)
  lines.push("По накладной груз забрали 14 марта.")
  assert.equal(hasLaterAnswer(transcript(lines), ["1", "2"], question), true)
})

test("ownership can be clarified independently of the top-up amount", () => {
  const lines = ["Это с вас троих, получается?", "С него аккаунты только.", "За день поступило 200 рублей."]
  const question = "Чьи аккаунты учитывались в пополнениях?"
  assert.equal(hasLaterAnswer(transcript(lines), ["1", "2"], question), false)
  lines.push("Проверил выписку. Учитывали только мой аккаунт.")
  assert.equal(hasLaterAnswer(transcript(lines), ["1", "2"], question), true)
})

test("a confirmed delivery count is distinct from its freight charge", () => {
  const question = "Сколько коробок получили?"
  const lines = [question, "Пока не знаем.", "За доставку коробок заплатили 800 рублей."]
  assert.equal(hasLaterAnswer(transcript(lines), ["1", "2"], question), false)
  lines.push("Вскрыли машину. Получили шесть коробок.")
  assert.equal(hasLaterAnswer(transcript(lines), ["1", "2"], question), true)
})

test("a tentative location is resolved only by later agreement on the same place", () => {
  const question = "Что может подтвердить реплику «Возможно, у библиотеки»?"
  const lines = ["Возможно, у библиотеки.", "Договорились об оплате.", "Мы не договорились о библиотеке."]
  assert.equal(hasLaterAnswer(transcript(lines), ["1"], question), false)
  lines.push("Согласовали встречу у библиотеки.")
  assert.equal(hasLaterAnswer(transcript(lines), ["1"], question), true)
})
