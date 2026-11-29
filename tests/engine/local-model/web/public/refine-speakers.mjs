import { speechAsset } from "./speech-assets.mjs"
import { reviewWindows } from "./voice-windows.mjs"
import { speakerFeatures } from "./speaker-features.mjs"

// Drop portions where both people are active before measuring a speaker's voice.
function exclusiveAudio(audio, segment, segments) {
  const begin = Math.max(0, Math.round(segment.start * 16000))
  const end = Math.min(audio.length, Math.round(segment.end * 16000))
  const excluded = segments.filter(s => s.speaker !== segment.speaker && s.start < segment.end && s.end > segment.start)
  if (!excluded.length) return audio.subarray(begin, end)
  const out = new Float32Array(Math.max(0, end - begin))
  let read = begin, written = 0
  for (const other of excluded) {
    const stop = Math.min(end, Math.round(other.start * 16000))
    if (stop > read) {
      out.set(audio.subarray(read, stop), written)
      written += stop - read
    }
    read = Math.max(read, Math.round(other.end * 16000))
  }
  if (end > read) {
    out.set(audio.subarray(read, end), written)
    written += end - read
  }
  return out.subarray(0, written)
}

function distance(a, b) {
  let sum = 0
  for (let i = 0; i < a.length; i++) sum += (a[i] - b[i]) ** 2
  return sum
}

// Ward linkage minimizes the increase in within-cluster squared distances.
// Bound the clustering matrix for long conversations, keeping samples across the recording.
function clusters(vectors) {
  const count = Math.min(vectors.length, 256)
  const groups = Array.from({ length: count }, (_, i) => ({
    mean: Float64Array.from(vectors[Math.round(i * (vectors.length - 1) / (count - 1))]),
    size: 1, members: [i],
  }))
  const distances = Array.from({length: count}, () => new Float64Array(count))
  function update(i) {
    const a = groups[i]
    for (let j = 0; j < count; j++) {
      const b = groups[j]
      if (i !== j && b.size) distances[i][j] = distances[j][i] =
        a.size * b.size / (a.size + b.size) * distance(a.mean, b.mean)
    }
  }
  groups.forEach((_,i) => update(i))
  for (let remain = count; remain > 2; remain--) {
    let best = Infinity, left, right
    for (let i = 0; i < count; i++) if (groups[i].size) {
      for (let j = i + 1; j < count; j++) if (groups[j].size && distances[i][j] < best) {
        best = distances[i][j]; left = i; right = j
      }
    }
    const a = groups[left], b = groups[right], size = a.size + b.size
    for (let k = 0; k < a.mean.length; k++) a.mean[k] = (a.mean[k] * a.size + b.mean[k] * b.size) / size
    a.size = size
    a.members.push(...b.members)
    b.size = 0
    update(left)
  }
  const [a,b] = groups.filter(g => g.size)
  const labels = vectors.map(v => distance(v, a.mean) < distance(v, b.mean) ? 0 : 1)
  for (const [label,g] of [a,b].entries()) for (const i of g.members) {
    labels[Math.round(i * (vectors.length - 1) / (count - 1))] = label
  }
  return labels
}

export async function prepareSpeakerReview(assets, weights) {
  const ort = await import(speechAsset(assets, "ort.wasm.min.mjs"))
  const model = await ort.InferenceSession.create(weights, { executionProviders: ["wasm"] })
  async function embed(pcm) {
    const values = speakerFeatures(pcm)
    const x = new ort.Tensor("float32", values, [1, values.length / 80, 80])
    try {
      const { embedding } = await model.run({ x })
      try {
        const norm = Math.hypot(...embedding.data)
        if (Number.isFinite(norm) && norm > 0) return Float32Array.from(embedding.data, v => v / norm)
      } finally { embedding.dispose() }
    } finally { x.dispose() }
  }
  return {
    review: (audio, input, progress) => reviewSpeakerSegments(audio, input, embed, progress),
    separatedVoices: (audio, regions) => identifySeparatedVoices(audio, regions, embed),
  }
}

export async function identifySeparatedVoices(audio, regions, embed) {
  // A short, reasonably isolated phrase gives an embedding for a real voice.
  // Use this route only when both groups clearly differ on every such phrase.
  if (regions.length < 2 || regions.length > 24 || regions.some(([start, end]) => end - start < 8800)) return
  const measured = []
  for (const [start, end] of regions) {
    const clip = audio.subarray(start, Math.min(end, start + 8 * 16000))
    const vector = await embed(clip)
    if (!vector) return
    measured.push(vector)
  }
  const labels = clusters(measured)
  let within = 0, between = Infinity
  for (let i = 0; i < measured.length; i++) {
    for (let j = 0; j < i; j++) {
      const gap = distance(measured[i], measured[j])
      if (labels[i] === labels[j]) within = Math.max(within, gap)
      else between = Math.min(between, gap)
    }
  }
  if (!Number.isFinite(between) || between < 1 || between < within + .2) return
  return regions.map(([start, end], i) => ({
    start: Math.max(i ? regions[i - 1][1] : 0, start - 1920) / 16000,
    end: Math.min(i + 1 < regions.length ? regions[i + 1][0] : audio.length, end + 1920) / 16000,
    speaker: labels[i],
  }))
}

export async function reviewSpeakerSegments(audio, input, embed, progress) {
  const speakers = [...new Set(input.map(s => s.speaker))]
  if (input.length < 8 || speakers.length !== 2) return input
  // The diarizer can produce labels such as 1 and 2. Ward linkage uses 0 and 1 locally.
  const segments = input.map(s => ({ ...s, speaker: speakers.indexOf(s.speaker) })).sort((a,b) => a.start - b.start)
  const restore = items => items.map(s => ({ ...s, speaker: speakers[s.speaker] }))
  if (audio.length >= 45 * 16000) return restore(await reviewWindows(audio, segments, embed, clusters, distance, progress))
  const measured = []
  for (const [index,s] of segments.entries()) {
    const pcm = exclusiveAudio(audio, s, segments)
    if (pcm.length < 8000) continue
    const offset = Math.max(0, Math.floor((pcm.length - 8 * 16000) / 2))
    const vector = await embed(pcm.subarray(offset, offset + 8 * 16000))
    if (vector) measured.push({ index, vector })
    if (index % 4 === 0) progress((index + 1) / segments.length)
  }
  if (measured.length < 4) return input
  const labels = clusters(measured.map(m => m.vector))
  let agrees = 0, disagrees = 0
  for (const [i,m] of measured.entries()) {
    const s = segments[m.index], weight = Math.min(3, s.end - s.start)
    if (labels[i] === s.speaker) agrees += weight
    else disagrees += weight
  }
  const revised = segments.map(s => ({...s}))
  for (const [i,m] of measured.entries()) revised[m.index].speaker = agrees >= disagrees ? labels[i] : 1 - labels[i]
  return restore(revised)
}
