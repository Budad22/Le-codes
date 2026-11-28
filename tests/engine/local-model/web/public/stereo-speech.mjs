// At 16 kHz, use the two original tracks only when both independently dominate
// for sustained periods. Typical stereo room recordings still use diarization.
const frame = 640

export function hasSeparateTracks(left, right) {
  if (left.length !== right.length || left.length < 16000) return false
  const levels = [left, right].map(samples => {
    const rms = new Float32Array(Math.floor(samples.length / frame))
    for (let i = 0; i < rms.length; i++) {
      let energy = 0
      for (let j = i * frame; j < (i + 1) * frame; j++) energy += samples[j] ** 2
      rms[i] = Math.sqrt(energy / frame)
    }
    return rms
  })
  const peaks = levels.map(rms => rms.slice().sort()[Math.floor(.95 * rms.length)])
  if (Math.min(...peaks) < .001) return false
  const exclusive = [0, 0]
  let active = 0
  for (let i = 0; i < levels[0].length; i++) {
    const a = levels[0][i] / peaks[0], b = levels[1][i] / peaks[1]
    if (Math.max(a, b) < .1) continue
    active++
    if (a > 7 * b) exclusive[0]++
    if (b > 7 * a) exclusive[1]++
  }
  return Math.min(...exclusive) >= Math.max(8, .06 * active) &&
    exclusive[0] + exclusive[1] >= .7 * active
}

export async function transcribeTracks(channels, recognize, progress) {
  const turns = []
  const distinct = []
  for (const [channel, samples] of channels.entries()) {
    const words = await recognize(samples, fraction => progress((channel + fraction) / 2))
    let current
    let count = 0
    for (const word of words) {
      if (!/[\p{L}\d]/u.test(word.text)) continue
      const startMs = Math.round(word.start * 1000), endMs = Math.round(word.end * 1000)
      if (!current || startMs - current.endMs > 750) {
        current = { channel, text: "", startMs, endMs, overlap: false, uncertain: false, reviewWords: [] }
        turns.push(current)
      }
      current.text += (current.text ? " " : "") + word.text
      current.endMs = endMs
      if (word.posteriorSum / word.text.length < .84) current.reviewWords.push({ text: word.text, startMs, endMs })
      count++
    }
    distinct.push(count)
  }
  if (Math.min(...distinct) === 0) return
  turns.sort((a, b) => a.startMs - b.startMs || a.channel - b.channel)
  const last = [], firstChannel = turns[0].channel
  return turns.map((turn, i) => {
    const other = last[1 - turn.channel]
    if (other && other.endMs > turn.startMs) { other.overlap = true; turn.overlap = true }
    last[turn.channel] = turn
    turn.id = i + 1
    turn.speakerId = "Участник " + (turn.channel === firstChannel ? 1 : 2)
    return turn
  }).map(({ channel, ...turn }) => turn)
}
