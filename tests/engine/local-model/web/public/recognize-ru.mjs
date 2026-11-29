import { speechAsset, wasmPaths } from "./speech-assets.mjs"
// T-one takes 300 ms of 8 kHz PCM and emits ten CTC frames per call.
const chunkSize = 2400
const stateSize = 219729
const blank = 34
const coefficients = Array.from({ length: 31 }, (_, i) => {
  const k = i - 15
  return (k ? Math.sin(2 * Math.PI * 0.225 * k) / (Math.PI * k) : 0.45) *
    (0.54 - 0.46 * Math.cos(2 * Math.PI * i / 30))
})
const gain = coefficients.reduce((a, b) => a + b, 0)

function pcm(samples, index) {
  let sum = 0
  for (let i = 0; i < coefficients.length; i++) sum += coefficients[i] * (samples[index + i - 15] || 0)
  return Math.round(32767 * Math.max(-1, Math.min(1, sum / gain)))
}

export async function prepareRecognizer(assets) {
  const ort = await import(speechAsset(assets, "ort.wasm.min.mjs"))
  ort.env.wasm.wasmPaths = wasmPaths(assets)
  ort.env.wasm.numThreads = 1
  const alphabet = []
  const response = await fetch(speechAsset(assets, "tokens.txt"))
  if (!response.ok) throw Error("Не удалось загрузить алфавит модели речи")
  for (const line of (await response.text()).trimEnd().split(/\r?\n/)) {
    const [, token, id] = line.match(/^(.*) (\d+)$/)
    alphabet[Number(id)] = token
  }
  const model = await ort.InferenceSession.create(speechAsset(assets, "model.onnx"), { executionProviders: ["wasm"] })
  return async function recognize(samples, progress) {
    const values = new Int32Array(chunkSize)
    const signal = new ort.Tensor("int32", values, [1, chunkSize, 1])
    let state = new ort.Tensor("float16", new Uint16Array(stateSize), [1, stateSize])
    const words = []
    let word, previous = -1
    try {
      for (let start = 0; start < samples.length / 2 + 8000; start += chunkSize) {
        for (let i = 0; i < chunkSize; i++) values[i] = pcm(samples, 2 * (start + i))
        const result = await model.run({ signal, state })
        state.dispose()
        state = result.state_next
        const scores = result.logprobs.data
        for (let frame = 0; frame < 10; frame++) {
          let id = 0
          for (let k = 1; k < alphabet.length; k++) {
            if (scores[frame * alphabet.length + k] > scores[frame * alphabet.length + id]) id = k
          }
          if (id !== blank && id !== previous) {
            const time = start / 8000 + frame * 0.03
            if (alphabet[id] === " ") {
              if (word) words.push(word)
              word = undefined
            } else {
              word ??= { text: "", start: time, end: time, posteriorSum: 0 }
              word.posteriorSum += Math.exp(scores[frame * alphabet.length + id])
              word.text += alphabet[id]
              word.end = time + 0.03
            }
          }
          previous = id
        }
        result.logprobs.dispose()
        if (start % (10 * chunkSize) === 0) progress(Math.min(1, (2 * start) / samples.length))
      }
      if (word) words.push(word)
      return words
    } finally { signal.dispose(); state.dispose() }
  }
}

// Estimate emission delay from pauses in this recording. Speech inside long segments
// contributes equally at all offsets, while the boundaries distinguish useful shifts.
export function attribute(words, segments, duration) {
  if (!words.length) return []
  const sorted = [...segments].sort((a, b) => a.start - b.start)
  const names = new Map()
  for (const s of sorted) if (!names.has(s.speaker)) names.set(s.speaker, "Участник " + (names.size + 1))
  const distance = (t, s) => Math.max(s.start - t, t - s.end, 0)
  function scan(delay, assign) {
    const turns = []
    const spoken = new Map()
    let cost = 0, cursor = 0
    for (const w of words) {
      const t = (w.start + w.end) / 2 - delay
      while (cursor + 1 < sorted.length && sorted[cursor].end < t && sorted[cursor + 1].start < t) cursor++
      let nearest = sorted[cursor], gap = nearest ? distance(t, nearest) : Infinity
      let overlap = false
      for (let i = cursor + 1; i < sorted.length; i++) {
        const s = sorted[i], d = distance(t, s)
        if (s.start > t && d > gap) break
        if (d === 0 && gap === 0 && nearest?.speaker !== s.speaker) overlap = true
        if (d < gap) { nearest = s; gap = d }
      }
      cost += Math.min(1, gap) ** 2
      if (!assign) continue
      const speakerId = names.get(nearest?.speaker) || "Говорящий не определён"
      const startMs = Math.round(1000 * Math.min(duration, Math.max(0, w.start - delay)))
      const endMs = Math.round(1000 * Math.min(duration, Math.max(0, w.end - delay)))
      const uncertain = gap > 0.8
      let turn = turns[turns.length - 1]
      if (!turn || turn.speakerId !== speakerId || startMs - turn.endMs > 1000) {
        turn = { id: turns.length + 1, speakerId, text: "", startMs, endMs, overlap: false, uncertain, reviewWords: [] }
        turns.push(turn)
      }
      turn.text += (turn.text ? " " : "") + w.text
      turn.endMs = endMs
      if (nearest && !uncertain) {
        const use = spoken.get(nearest)
        if (use) use.last = turn
        else spoken.set(nearest, { first: turn, last: turn })
      }
      turn.overlap ||= overlap
      turn.uncertain ||= uncertain
      if (assign && w.posteriorSum / w.text.length < 0.84) {
        const last = turn.reviewWords.at(-1)
        if (last && startMs - last.endMs <= 300) {
          last.text += " " + w.text
          last.endMs = endMs
        } else if (w.text.length > 1) turn.reviewWords.push({ text: w.text, startMs, endMs })
      }
    }
    if (!assign) return cost
    // During crosstalk, a speaker boundary can split "не буду" into two apparent
    // positions. Keep both fragments for playback and correction.
    for (let i = 1; i < turns.length; i++) {
      const previous = turns[i - 1], current = turns[i]
      if (previous.speakerId !== current.speakerId && (previous.overlap || current.overlap) &&
          current.startMs - previous.endMs < 500 && /(?:^|\s)не$/iu.test(previous.text) &&
          /^\p{L}+[.!?…]?$/u.test(current.text)) {
        if (previous.text.trim().split(/\s+/u).length <= 2) previous.splitNegation = true
        current.splitNegation = true
      }
    }
    // Acoustic segmentation includes the beginning and end of speech even when CTC
    // fires a letter after its onset. Keep internal pauses between separate turns.
    for (const [segment, { first, last }] of spoken) {
      first.startMs = Math.min(first.startMs, Math.max(0, Math.round(segment.start * 1000)))
      last.endMs = Math.max(last.endMs, Math.round(Math.min(duration, segment.end) * 1000))
    }
    return turns
  }
  let best = 0, least = Infinity
  for (let i = 0; i <= 14; i++) {
    const delay = i * 0.05, cost = scan(delay, false)
    if (cost < least) { best = delay; least = cost }
  }
  return scan(best, true)
}
