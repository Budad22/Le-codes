import test from "node:test"
import assert from "node:assert/strict"
import { hasSeparateTracks, transcribeTracks } from "./local-model/web/public/stereo-speech.mjs"

test("two tracks require audible independent activity on both sides", () => {
  const left = Float32Array.from({ length: 64000 }, (_, i) => i % 16000 < 8000 ? .1 : 0)
  const right = left.map(v => v ? 0 : .04)
  assert.equal(hasSeparateTracks(left, right), true)
  assert.equal(hasSeparateTracks(left, left.map(v => -v / 4)), false)
  assert.equal(hasSeparateTracks(left, new Float32Array(left.length)), false)
  assert.equal(hasSeparateTracks(left, left.slice(100)), false)
})

test("independent channels preserve simultaneous words, playback times and uncertainty", async () => {
  const channels = [new Float32Array([0]), new Float32Array([1])]
  const streams = [[{ start: 1, end: 1.4, text: "Пять", posteriorSum: 3.9 }],
    [{ start: .8, end: 1.1, text: "Семь", posteriorSum: 2.1 },
      { start: 3, end: 3.3, text: "мест", posteriorSum: 3.9 }]]
  const turns = await transcribeTracks(channels, s => streams[s[0]], () => {})
  assert.deepEqual(turns.map(t => [t.speakerId, t.id, t.startMs, t.endMs, t.overlap]),
    [["Участник 1", 1, 800, 1100, true], ["Участник 2", 2, 1000, 1400, true],
      ["Участник 1", 3, 3000, 3300, false]])
  assert.deepEqual(turns[0].reviewWords, [{ text: "Семь", startMs: 800, endMs: 1100 }])
  assert.equal(await transcribeTracks(channels, s => s[0] ? [] : streams[0], () => {}), undefined)
})
