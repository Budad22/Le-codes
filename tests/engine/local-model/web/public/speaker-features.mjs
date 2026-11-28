// The ERes2Net frontend uses 80 Kaldi log-mel filters on 16 kHz mono samples.
const fftSize = 512
const frameLength = 400
const window = Float64Array.from({ length: frameLength }, (_, i) =>
  (0.5 - 0.5 * Math.cos(2 * Math.PI * i / (frameLength - 1))) ** 0.85)
const cos = Float64Array.from({ length: fftSize / 2 }, (_, i) => Math.cos(-2 * Math.PI * i / fftSize))
const sin = Float64Array.from({ length: fftSize / 2 }, (_, i) => Math.sin(-2 * Math.PI * i / fftSize))
const reverse = Uint16Array.from({ length: fftSize }, (_, i) => {
  let value = 0
  for (let bit = 0; bit < 9; bit++) value = (value << 1) | ((i >> bit) & 1)
  return value
})
const mel = hz => 1127 * Math.log1p(hz / 700)
const low = mel(20), spacing = (mel(7600) - low) / 81
const filters = Array.from({ length: 80 }, (_, i) => {
  const weights = []
  for (let bin = 0; bin < fftSize / 2; bin++) {
    const weight = 1 - Math.abs((mel(16000 * bin / fftSize) - low) / spacing - (i + 1))
    if (weight > 0) weights.push([bin, weight])
  }
  return weights
})

export function speakerFeatures(pcm) {
  const frames = Math.floor((pcm.length + 80) / 160)
  const result = new Float32Array(frames * 80)
  const means = new Float64Array(80)
  const real = new Float64Array(fftSize), imag = new Float64Array(fftSize)
  const raw = new Float64Array(frameLength)
  for (let frame = 0; frame < frames; frame++) {
    const start = frame * 160 - 120
    let mean = 0
    for (let i = 0; i < frameLength; i++) {
      let pos = start + i
      if (pos < 0) pos = -pos - 1
      if (pos >= pcm.length) pos = 2 * pcm.length - pos - 1
      raw[i] = pcm[pos]
      mean += raw[i]
    }
    mean /= frameLength
    real.fill(0); imag.fill(0)
    for (let i = 0; i < frameLength; i++) {
      const prev = raw[i ? i - 1 : 0] - mean
      real[reverse[i]] = (raw[i] - mean - 0.97 * prev) * window[i]
    }
    for (let size = 2; size <= fftSize; size *= 2) {
      const half = size / 2, step = fftSize / size
      for (let base = 0; base < fftSize; base += size) {
        for (let k = 0; k < half; k++) {
          const a = base + k, b = a + half, j = k * step
          const re = cos[j] * real[b] - sin[j] * imag[b]
          const im = cos[j] * imag[b] + sin[j] * real[b]
          real[b] = real[a] - re; imag[b] = imag[a] - im
          real[a] += re; imag[a] += im
        }
      }
    }
    for (let k = 0; k < fftSize/2; k++) real[k] = real[k] ** 2 + imag[k] ** 2
    for (let i = 0; i < 80; i++) {
      let sum = 0
      for (const [bin, weight] of filters[i]) sum += real[bin] * weight
      const log = Math.log(Math.max(1.1920929e-7, sum))
      result[frame * 80 + i] = log
      means[i] += log
    }
  }
  for (let i = 0; i < result.length; i++) result[i] -= means[i % 80] / frames
  return result
}
