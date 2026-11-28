// GigaAM v3 uses 20 ms Hann windows, 10 ms steps and 64 log-mel bands at 16 kHz.
const frameSize = 320
const hop = 160
const bands = 64
const window = Float64Array.from({ length: frameSize }, (_, i) =>
  0.5 - 0.5 * Math.cos(2 * Math.PI * i / frameSize))
const cosine = Float64Array.from({ length: frameSize }, (_, i) => Math.cos(2 * Math.PI * i / frameSize))
const sine = Float64Array.from({ length: frameSize }, (_, i) => -Math.sin(2 * Math.PI * i / frameSize))
const reverse = Uint8Array.from({ length: 64 }, (_, i) => {
  let value = 0
  for (let bit = 0; bit < 6; bit++) value = (value << 1) | ((i >> bit) & 1)
  return value
})
const mel = hz => Math.log1p(hz / 700)
const filters = Array.from({ length: bands }, (_, band) => {
  const weights = []
  for (let bin = 0; bin <= frameSize / 2; bin++) {
    const weight = 1 - Math.abs((bands + 1) * mel(bin * 50) / mel(8000) - band - 1)
    if (weight > 0) weights.push([bin, weight])
  }
  return weights
})

// Balance close and distant voices for recognition while retaining the original
// recording for speaker identification and playback. Input is always 16 kHz.
export function normalizeSpeechLevel(samples, start, end) {
  const radius = 6000
  const output = new Float32Array(end - start)
  let energy = 0
  for (let j = Math.max(0, start - radius); j < Math.min(samples.length, start + radius); j++) {
    energy += samples[j] ** 2
  }
  for (let i = start; i < end; i++) {
    if (i + radius < samples.length) energy += samples[i + radius] ** 2
    const count = Math.min(samples.length, i + radius + 1) - Math.max(0, i - radius)
    const rms = Math.sqrt(Math.max(1e-9, energy / count))
    const gain = Math.max(0.45, Math.min(8, 0.065 / rms))
    output[i - start] = Math.max(-1, Math.min(1, gain * samples[i]))
    if (i >= radius) energy -= samples[i - radius] ** 2
  }
  return output
}

export function gigaFeatures(pcm) {
  const frames = Math.max(0, Math.floor((pcm.length - frameSize) / hop) + 1)
  const data = new Float32Array(frames * bands)
  const real = new Float64Array(frameSize), imag = new Float64Array(frameSize)
  const power = new Float64Array(frameSize / 2 + 1)
  for (let frame = 0; frame < frames; frame++) {
    // Five 64-point radix-two transforms, followed by the five-way combination.
    imag.fill(0)
    for (let group = 0; group < 5; group++) {
      for (let i = 0; i < 64; i++) {
        const pos = 5 * i + group
        real[group * 64 + reverse[i]] = pcm[frame * hop + pos] * window[pos]
      }
    }
    for (let size = 2; size <= 64; size *= 2) {
      for (let start = 0; start < frameSize; start += size) {
        for (let j = 0; j < size / 2; j++) {
          const a = start + j, b = a + size / 2, phase = frameSize * j / size
          const re = real[b] * cosine[phase] - imag[b] * sine[phase]
          const im = real[b] * sine[phase] + imag[b] * cosine[phase]
          real[b] = real[a] - re
          imag[b] = imag[a] - im
          real[a] += re
          imag[a] += im
        }
      }
    }
    for (let bin = 0; bin < power.length; bin++) {
      let re = 0, im = 0
      for (let group = 0; group < 5; group++) {
        const i = group * 64 + bin % 64, phase = bin * group % frameSize
        re += real[i] * cosine[phase] - imag[i] * sine[phase]
        im += imag[i] * cosine[phase] + real[i] * sine[phase]
      }
      power[bin] = re * re + im * im
    }
    for (const [band, weights] of filters.entries()) {
      let sum = 0
      for (const [bin, weight] of weights) sum += power[bin] * weight
      data[band * frames + frame] = Math.log(Math.max(1.1920929e-7, sum))
    }
  }
  return { data, frames }
}
