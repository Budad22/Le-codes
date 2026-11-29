// Keep the diarizer's silence and overlap boundaries. Re-identify only intervals
// with one active voice, using neighboring samples to avoid classifying a single word.
function activity(segments, length) {
  const changes = new Map()
  for (const s of segments) {
    const start = Math.max(0, Math.min(length, Math.round(s.start * 16000)))
    const end = Math.max(0, Math.min(length, Math.round(s.end * 16000)))
    if (end <= start) continue
    changes.set(start, (changes.get(start) || 0) + 1)
    changes.set(end, (changes.get(end) || 0) - 1)
  }
  let active = 0, previous = 0
  const runs = []
  for (const [at, change] of [...changes].sort((a, b) => a[0] - b[0])) {
    if (active && at > previous) runs.push({ start: previous, end: at, active })
    active += change
    previous = at
  }
  return runs
}

function smooth(vectors, initial, times, distance) {
  const centers = [new Float64Array(vectors[0].length), new Float64Array(vectors[0].length)]
  const count = [0, 0]
  for (const [i, vector] of vectors.entries()) {
    const label = initial[i]
    for (let k = 0; k < vector.length; k++) centers[label][k] += vector[k]
    count[label]++
  }
  if (!count[0] || !count[1]) return initial
  for (const [label, center] of centers.entries()) {
    for (let k = 0; k < center.length; k++) center[k] /= count[label]
  }
  let costs = centers.map(center => distance(vectors[0], center))
  const previous = new Uint8Array(2 * vectors.length)
  for (let i = 1; i < vectors.length; i++) {
    const penalty = 0.15 * Math.min(1, 0.5 / (times[i] - times[i - 1]))
    costs = centers.map((center, label) => {
      const stay = costs[label], change = costs[1 - label] + penalty
      previous[i * 2 + label] = stay <= change ? label : 1 - label
      return Math.min(stay, change) + distance(vectors[i], center)
    })
  }
  const labels = new Uint8Array(vectors.length)
  labels[labels.length - 1] = Number(costs[1] < costs[0])
  for (let i = labels.length - 1; i > 0; i--) labels[i - 1] = previous[2 * i + labels[i]]
  return labels
}

export async function reviewWindows(audio, segments, embed, cluster, distance, progress) {
  const runs = activity(segments, audio.length)
  const times = [], vectors = []
  const halfWindow = 12800, step = 8000
  const clip = new Float32Array(2 * halfWindow)
  let cursor = 0
  for (let center = step / 2; center < audio.length; center += step) {
    const start = center - halfWindow, end = center + halfWindow
    while (cursor < runs.length && runs[cursor].end <= start) cursor++
    let size = 0
    for (let i = cursor; i < runs.length && runs[i].start < end; i++) {
      const run = runs[i]
      if (run.active !== 1) continue
      const part = audio.subarray(Math.max(start, run.start), Math.min(end, run.end))
      clip.set(part, size)
      size += part.length
    }
    if (size >= 7200) {
      const vector = await embed(clip.subarray(0, size))
      if (vector) { times.push(center / 16000); vectors.push(vector) }
    }
    if ((center - step / 2) % (4 * step) === 0) progress(center / audio.length)
  }
  if (vectors.length < 4) return segments
  const labels = smooth(vectors, cluster(vectors), times, distance)
  const result = []
  let index = 0
  function add(start, end, speaker) {
    const previous = result.at(-1)
    if (previous && previous.end === start && previous.speaker === speaker) previous.end = end
    else result.push({ start, end, speaker })
  }
  for (const run of runs) {
    if (run.active > 1) {
      for (const speaker of [0, 1]) add(run.start / 16000, run.end / 16000, speaker)
      continue
    }
    for (let at = run.start; at < run.end;) {
      const end = Math.min(run.end, (Math.floor(at / step) + 1) * step)
      const mid = (at + end) / 32000
      while (index + 1 < times.length && mid > (times[index] + times[index + 1]) / 2) index++
      add(at / 16000, end / 16000, labels[index])
      at = end
    }
  }
  return result
}
