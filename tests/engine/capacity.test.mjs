import test from "node:test"
import assert from "node:assert/strict"
import { seatingProblem } from "../../engine/expectations/capacity.mjs"
import { meetingText } from "./local-model/web/meeting-export.mjs"

const turns = (a, b) => [{id: 4, speakerId: "А", text: a}, {id: 9, speakerId: "Б", text: b}]
const card = evidence => ({topic: "количество", turnIds: evidence.map(t => t.id), evidence})

test("a seating shortage quotes an exact shortfall with source IDs in the export", () => {
  const evidence = turns("Записалось 20 человек. Мне нужен зал на 20 мест.", "Я забронировал маленький зал. Там всего 10 мест.")
  const issue = card(evidence), result = seatingProblem(issue)
  assert.equal(result.problem, "Запрос — 20 мест, доступно 10. Разница — 10 мест.")
  assert.match(meetingText(evidence, 1, {revision:1,candidates:[{...issue,...result,explanation:"Две реплики."}]}), /\[4, 9\].*Разница — 10 мест/)
  const written = card(turns("Комната вмещает двадцать одно место.", "Нужно двадцать три места."))
  assert.match(seatingProblem(written).problem, /Разница — 2 места/)
})

test("bounds, alternative resources, spare capacity and unrelated quantities do not produce an exact shortfall", () => {
  for (const [a,b] of [
    ["Нужен зал примерно на 20 мест.", "Забронировали 10 мест."],
    ["Нужен зал на 20–25 мест.", "Забронировали 10 мест."],
    ["Нужен зал на 20 мест.", "Забронировали 10 мест и можем добавить стулья."],
    ["Нужен зал на 20 мест.", "Забронировали два зала по 10 мест."],
    ["Нужен зал на 20 мест.", "Забронировали комнату на 25 мест."],
    ["На экскурсию нужно 20 билетов.", "Я забронировал 10 билетов."],
  ]) assert.equal(seatingProblem(card(turns(a,b))), undefined)
})
