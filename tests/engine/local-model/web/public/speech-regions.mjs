import { speechAsset } from "./speech-assets.mjs"
export const sampleRate = 16000
const frame = 512
const context = 64
const batchSize = 256
const longPause = 3 * sampleRate
const speechPadding = Math.round(.7 * sampleRate)
export async function prepareSpeechRegions(assets) {
  const ort = await import(speechAsset(assets, "ort.wasm.min.mjs"))
  const model = await ort.InferenceSession.create(speechAsset(assets, "silero-vad.onnx"), {executionProviders: ["wasm"]})
  return async function speechRegions(samples) {
    const frames = Math.ceil(samples.length / frame)
    const result = []
    // Carry the recurrent state across batches of consecutive 32 ms frames.
    let h = new ort.Tensor("float32", new Float32Array(128), [1, 1, 128])
    let c = new ort.Tensor("float32", new Float32Array(128), [1, 1, 128])
    let start = -1, end = 0
    try {
      for (let offset = 0; offset < frames; offset += batchSize) {
        const count = Math.min(batchSize, frames - offset)
        const data = new Float32Array(count * (frame + context))
        for (let i = 0; i < count; i++) {
          const at = (offset + i) * frame
          const left = Math.max(0, at - context)
          data.set(samples.subarray(left, at + frame), i * (frame + context) + context - (at - left))
        }
        const input = new ort.Tensor("float32",data, [count, frame + context])
        let output
        try { output = await model.run({input, h, c}) }
        finally { input.dispose() }
        h.dispose()
        c.dispose()
        h = output.hn
        c = output.cn
        try {
          for (const [i, probability] of output.speech_probs.data.entries()) {
            const at = (offset + i) * frame
            if (probability >= .35 || (start >= 0 && probability >= .25)) {
              if (start < 0) start = at
              end = Math.min(at + frame, samples.length)
            } else if (start >= 0 && at - end >= .24 * sampleRate) {
              result.push([start, end])
              start = -1
            }
          }
        } finally { output.speech_probs.dispose() }
      }
      if (start >= 0) result.push([start, end])
      return result
    } finally {
      h.dispose()
      c.dispose()
    }
  }
}

export function speechWindows(regions, size, padding = speechPadding) {
  const spans = []
  for (const [start, end] of regions) {
    const previous = spans.at(-1)
    if (previous && start - previous[1] < longPause) previous[1] = end
    else spans.push([start, end])
  }
  return spans.map(([speechStart, speechEnd], index) => ({
    start: index === 0 && speechStart < longPause ? 0 : Math.max(0, speechStart - padding),
    end: index === spans.length - 1 && size - speechEnd < longPause ? size : Math.min(size, speechEnd + padding),
    speechStart,
  }))
}

export async function recognizeSpeech(samples, regions, recognize, progress) {
  const windows = speechWindows(regions, samples.length)
  const words = []
  for (const [index, { start, end, speechStart }] of windows.entries()) {
    const offset = start / sampleRate
    const earliest = start ? Math.max(start / sampleRate, speechStart / sampleRate - .25) : 0
    const part = await recognize(samples.subarray(start, end), fraction => progress((index + fraction) / windows.length))
    for (const word of part) {
      if (!/[\p{L}\p{N}]/u.test(word.text)) continue
      // Some CTC tokens are emitted at the start of a padded clip. Keep the
      // token and anchor it near the audible phrase on the original timeline.
      const at = Math.max(earliest, word.start + offset)
      words.push({ ...word, start: at, end: Math.max(at, word.end + offset) })
    }
  }
  return words
}

export async function diarizeWithoutLongPauses(samples, regions, detect) {
  const windows = speechWindows(regions, samples.length, Math.round(.04 * sampleRate))
  if (!windows.length) return []
  if (windows.length === 1 && windows[0].start === 0 && windows[0].end === samples.length) {
    return detect(samples)
  }
  const total = windows.reduce((n, { start, end }) => n + end - start, 0)
  const compact = new Float32Array(total)
  let offset = 0
  const mapping = windows.map(({ start, end }) => {
    compact.set(samples.subarray(start, end), offset)
    const piece = { start, offset, length: end - start }
    offset += piece.length
    return piece
  })
  const detected = await detect(compact)
  const original = []
  let first = 0
  for (const segment of detected) {
    const left = Math.round(segment.start * sampleRate)
    const right = Math.round(segment.end * sampleRate)
    while (first < mapping.length && mapping[first].offset + mapping[first].length <= left) first++
    for (let i = first; i < mapping.length && mapping[i].offset < right; i++) {
      const piece = mapping[i]
      const start = Math.max(left, piece.offset)
      const end = Math.min(right, piece.offset + piece.length)
      if (end <= start) continue
      const shift = piece.start - piece.offset
      original.push({ ...segment, start: (start + shift) / sampleRate, end: (end + shift) / sampleRate })
    }
  }
  return original
}
