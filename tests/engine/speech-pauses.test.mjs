import test from "node:test"
import assert from "node:assert/strict"
import {
  diarizeWithoutLongPauses, recognizeSpeech, sampleRate, speechWindows,
} from "./local-model/web/public/speech-regions.mjs"

test("a long pause saves inference work and stays on the original timeline", async () => {
  const audio = new Float32Array(31 * sampleRate)
  const spoken = [[sampleRate, 2 * sampleRate], [26 * sampleRate, 29 * sampleRate]]
  const windows = speechWindows(spoken, audio.length)
  assert.equal(windows.length, 2)
  const result = await recognizeSpeech(audio, spoken, async () => [{text: "слово", start: 0, end: .08}], () => {})
  assert.equal(result.length, 2)
  assert.equal(result[0].start, 0)
  assert.equal(result[1].start, 25.75)
  const diarized = await diarizeWithoutLongPauses(audio, spoken, compact => {
    assert.ok(compact.length < 8 * sampleRate)
    return [{ start: 0, end: compact.length / sampleRate, speaker: 0 }]
  })
  assert.deepEqual(diarized, [
    { start: 0, end: 2.04, speaker: 0 }, { start: 25.96, end: 31, speaker: 0 },
  ])
})
