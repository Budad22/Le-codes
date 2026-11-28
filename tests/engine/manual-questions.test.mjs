import assert from "node:assert/strict"
import test from "node:test"
import { meetingText } from "./local-model/web/meeting-export.mjs"
import { questionsForReview } from "./local-model/web/meeting-questions.mjs"

const turns = [
  { id: 3, speakerId: "Ира", text: "В зале нужно 20 мест.", startMs: 3000, endMs: 5000 },
  { id: 9, speakerId: "Олег", text: "Я забронировал зал на 10 мест.", startMs: 8000, endMs: 11000 },
  { id: 11, speakerId: "Ира", text: "Понятно." },
]
const fromModel = {
  turnIds: [3, 9],
  agreement: turns[2],
  evidence: [{ ...turns[0], text: "20" }, { ...turns[1], text: "10" }],
  question: "Сколько мест нужно? Как поступить?",
}

test("a model-reported agreement becomes an open question with two original quotes", () => {
  const report = { revision: 4, candidates: [], resolved: [fromModel, { ...fromModel, turnIds: [9, 3] }] }
  const review = questionsForReview(turns, report)
  assert.equal(review.questions.length, 1)
  assert.deepEqual(review.questions[0].evidence, turns.slice(0, 2))
  assert.equal(review.questions[0].question, "Сколько мест нужно?")
  assert.equal(review.questions[0].closed, false)
  const exported = meetingText(turns, 4, review)
  assert.match(exported, /Вопросы по заседанию\n\n\[3\] 0:03–0:05 Ира: В зале нужно 20 мест\.[\s\S]+Сколько мест нужно\?\nВопрос открыт/)
  assert.doesNotMatch(exported, /Как поступить\?|Вопрос закрыт/)
})

test("a manually closed question survives a repeated analysis of the same wording only", () => {
  const report = { revision: 4, candidates: [fromModel] }
  const review = questionsForReview(turns, report)
  review.questions[0].closed = true
  const repeated = questionsForReview(turns, report, review)
  assert.equal(repeated.questions[0].closed, true)
  assert.match(meetingText(turns, 4, repeated), /Вопрос закрыт/)
  assert.doesNotMatch(meetingText(turns, 5, repeated), /Вопросы по заседанию/)
  assert.equal(questionsForReview(turns, { ...report, revision: 5 }, review).questions[0].closed, false)
  const newQuestion = { ...report, candidates: [{ ...fromModel, question: "Кто забронирует новый зал?" }] }
  assert.equal(questionsForReview(turns, newQuestion, review).questions[0].closed, false)
})
