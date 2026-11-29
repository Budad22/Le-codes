import assert from "node:assert/strict"
import test from "node:test"
import { groundedPoints } from "../../engine/speech/recap-points.mjs"

test("a date in the continuation of a spoken sentence retains its subject and citations", () => {
  const points = groundedPoints([
    { id: 1, speakerId: "А", text: "Далее прикладывается справка" },
    { id: 2, speakerId: "А", text: "об оплате от 17 мая." },
    { id: 3, speakerId: "Б", text: "Прошу принять документы." },
  ], [])
  assert.deepEqual(points[0], { text: "К материалам прилагается справка об оплате от 17 мая.", turnIds: [1, 2] })
  assert.deepEqual(points[1].turnIds, [3])
})
