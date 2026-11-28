import test from "node:test"
import assert from "node:assert/strict"
import { identifySeparatedVoices, reviewSpeakerSegments } from "./local-model/web/public/refine-speakers.mjs"
import { attribute } from "./local-model/web/public/recognize-ru.mjs"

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

test("an uncertain prefix stays with the same speaker's phrase", () => {
  const transcript = [
    { text: "А", start: 0, end: 0.04, posteriorSum: 0.7 },
    { text: "когда", start: 0.84, end: 1.1, posteriorSum: 4.8 },
    { text: "встреча?", start: 1.18, end: 1.66, posteriorSum: 7.5 },
    { text: "Завтра.", start: 25.82, end: 26.14, posteriorSum: 6.5 },
  ]
  const segments = [{ speaker: 0, start: 0.83, end: 1.75 },
                    { speaker: 1, start: 25.8, end: 26.25 }]
  const turns = attribute(transcript, segments, 27)
  assert.deepEqual(turns.map(({speakerId, text, uncertain}) => [speakerId, text, uncertain]), [
    ["Участник 1", "А когда встреча?", true],
    ["Участник 2", "Завтра.", false],
  ])
  assert.ok(turns[1].startMs - turns[0].endMs > 23_000)
})

test("speaker evidence does not force a second cluster on the same voice", async () => {
  const regions = [[0,16000],[24000,40000],[48000,64000]]
  const audio = new Float32Array(68000)
  audio.fill(1,24000,40000)
  const oneVoice = await identifySeparatedVoices(audio, regions, async clip => clip[0] ? [.96,.28] : [1,0])
  assert.equal(oneVoice, undefined)
  const twoVoices = await identifySeparatedVoices(audio, regions, async clip => clip[0] ? [0,1] : [1,0])
  assert.equal(twoVoices[0].speaker, twoVoices[2].speaker)
  assert.notEqual(twoVoices[0].speaker, twoVoices[1].speaker)
})
