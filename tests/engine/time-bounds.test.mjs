import { test } from "node:test"
import assert from "node:assert/strict"
import { fitsTimeBound } from "../../engine/expectations/time-bounds.mjs"

test("clock bounds respect ordering and apply only to the same event", () => {
  assert.equal(fitsTimeBound("Мне нужно уехать после 10:20.", "Поезд отправляется в 10:27."), true)
  assert.equal(fitsTimeBound("Нужно прибыть не позднее 18:30.", "Прибудем в 18:30."), true)
  assert.equal(fitsTimeBound("Хочу уехать после 10:20.", "Отправимся в 10:20."), false)
  assert.equal(fitsTimeBound("Хочу приехать к 10:20.", "Отправимся в 10:10."), false)
  assert.equal(fitsTimeBound("Нужно прибыть в среду до 11:00.", "Прибудем в четверг в 10:00."), false)
})
