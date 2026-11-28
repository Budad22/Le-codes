import test from "node:test"
import assert from "node:assert/strict"
import { decode } from "./local-model/web/public/recognize-giga.mjs"

test("late CTC punctuation keeps its text and the timestamp of the last spoken subword", () => {
  const tokens = ["▁пар", "ни", ".", "▁дальше", "<blank>"]
  const frames = 420
  const scores = new Float32Array(frames * tokens.length).fill(-10)
  const emissions = new Map([[0, 0], [3, 1], [400, 2], [419, 3]])
  for (let i = 0; i < frames; i++) scores[i * tokens.length + (emissions.get(i) ?? 4)] = 0
  const [first, second] = decode(scores, frames, tokens, 5)
  assert.equal(first.text, "парни.")
  assert.equal(first.start, 5)
  assert.ok(Math.abs(first.end - 5.16) < 1e-6)
  assert.equal(second.text, "дальше")
  assert.ok(second.start > 21)
})
