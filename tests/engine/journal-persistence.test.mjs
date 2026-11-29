import assert from "node:assert/strict"
import test from "node:test"
import { removeDialogueMessages, updateDialogueMessage } from "../../src/meeting/dialogue.ts"
import { decodeHistory } from "../../src/meeting/history.ts"

const encode = (entries, folders = []) => JSON.stringify({ schemaVersion: 1, entries, folders })
const entry = {
  id: "meeting-1",
  date: "29.11.2026",
  title: "Заседание от 29.11.2026",
  folders: ["Архив", "Работа", "Архив"],
  summary: "",
  messages: [
    { id: "first", text: "Документ в архиве.", speaker: 0 },
    { id: "second", text: "Посмотрите оригинал.", speaker: null },
  ],
  questions: [{ id: "question", text: "Где оригинал?", turnIds: ["first", "second"] }],
}

test("restores a completed server check with its questions and accepts older histories", () => {
  const analysisOrigin = "https://review.example.org"
  const checked = decodeHistory(encode([{ ...entry, analysisOrigin }])).journal.entries[0]
  assert.equal(checked.analysisOrigin, analysisOrigin)
  assert.deepEqual(checked.questions, entry.questions)
  assert.equal(decodeHistory(encode([entry])).journal.entries[0].analysisOrigin, undefined)
})

test("keeps intact hearings when a saved hearing or link is damaged", () => {
  const detached = { ...entry, id: "bad-link", messages: [entry.messages[0]] }
  const duplicate = { ...entry, title: "Дубликат" }
  const original = encode([entry, detached, null, duplicate], ["Входящие"])
  const { journal, damaged } = decodeHistory(original)
  assert.equal(damaged, true)
  assert.deepEqual(JSON.parse(JSON.stringify(journal.entries)), [{ ...entry, folders: ["Архив", "Работа"] }])
  assert.deepEqual(journal.folders, ["Входящие", "Архив", "Работа"])
})

test("opens older meetings with the original quotes and folders", () => {
  const { journal, damaged } = decodeHistory(encode([{
    id: "old", date: entry.date, title: "Встреча от " + entry.date, summary: "",
    folder: "Архив", quotes: ["Копия в папке.", ""], question: "Где оригинал?",
  }]))
  assert.equal(damaged, false)
  assert.equal(journal.entries[0].title, entry.title)
  assert.deepEqual(journal.entries[0].messages, [{ id: "old-0", speaker: 0, text: "Копия в папке." }])
  assert.deepEqual(journal.entries[0].questions[0].turnIds, ["old-0"])
  assert.deepEqual(journal.folders, ["Архив"])
})

test("distinguishes an empty history from an unreadable history", () => {
  assert.deepEqual(decodeHistory(null), { journal: { entries: [], folders: [] }, damaged: false })
  assert.throws(() => decodeHistory("{broken"))
  assert.throws(() => decodeHistory(JSON.stringify({ schemaVersion: 99, entries: [] })), /Invalid history/)
})

test("preserves the surviving source and removes a question with no sources", () => {
  const question = { ...entry.questions[0], answer: "В архиве.", resolved: true }
  const partial = removeDialogueMessages(entry.messages, [question], ["first"])
  assert.deepEqual(partial.questions, [{ ...question, turnIds: ["second"] }])
  assert.equal(decodeHistory(encode([{ ...entry, ...partial }])).damaged, false)
  assert.deepEqual(removeDialogueMessages(partial.messages, partial.questions, ["second"]),
    { messages: [], questions: [] })
})

test("editing a reply keeps the user's linked question and reopens it", () => {
  const question = { ...entry.questions[0], answer: "В архиве.", resolved: true }
  const suggestion = { id: "suggested", text: "Куда ушёл оригинал?", turnIds: ["first"], suggested: true }
  const unrelated = { id: "unrelated", text: "Кто проверит?", turnIds: ["second"] }
  const updated = { ...entry.messages[0], text: "Документ в канцелярии.", speaker: 1 }
  const next = updateDialogueMessage(entry.messages, [question, suggestion, unrelated], updated)
  assert.deepEqual(next.messages, [updated, entry.messages[1]])
  assert.deepEqual(next.questions.map(item => item.id), [question.id, unrelated.id])
  assert.equal(next.questions[0].resolved, false)
  assert.equal(next.questions[0].answer, question.answer)
  assert.deepEqual(next.questions[0].turnIds, question.turnIds)
  assert.equal(next.questions[1], unrelated)
})
