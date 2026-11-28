import test from "node:test"
import assert from "node:assert/strict"
import { reviewSpeakerSegments } from "./local-model/web/public/refine-speakers.mjs"

test("speaker refinement preserves both original identifiers even for unmeasured turns", async () => {
  const input = Array.from({ length: 8 }, (_, i) => ({
    speaker: i % 2 ? 2 : 1, start: i, end: i + (i === 7 ? 0.1 : 0.8),
  }))
  const audio = new Float32Array(8 * 16000)
  for (const s of input) audio.fill(s.speaker === 2 ? -1 : 1, s.start * 16000, s.end * 16000)
  const embed = async pcm => [pcm[0], 0]
  const result = await reviewSpeakerSegments(audio, input, embed, () => {})
  assert.deepEqual(result, input)
})
