import { speechAsset, wasmPaths } from "./speech-assets.mjs"
import { gigaFeatures, normalizeSpeechLevel } from "./giga-features.mjs"

async function read(url) {
  const response = await fetch(url)
  if (!response.ok) throw Error("Не удалось открыть файл модели речи: " + url.split("/").pop())
  return response
}

function expand(packed, manifest) {
  const expanded = new Uint8Array(manifest.bytes)
  let offset = 0
  for (const { start, count } of manifest.records) {
    const groups = Math.ceil(count / manifest.block)
    const codes = start + 2 * groups
    for (let j = 0; j < count; j++) {
      const group = Math.floor(j / manifest.block)
      const byte = packed[codes + (j >>> 1)]
      const level = j % 2 ? byte >>> 4 : byte & 15
      expanded[offset + j] = packed[start + group] + Math.floor((level * packed[start + groups + group] + 7) / 15)
    }
    offset += count
  }
  return expanded
}

async function load(assets, ort) {
  const [manifest, binary] = await Promise.all([
    read(speechAsset(assets, "weights.json")).then(r => r.json()),
    read(speechAsset(assets, "weights.q4")).then(r => r.arrayBuffer()),
  ])
  return ort.InferenceSession.create(speechAsset(assets, "model.onnx"), {
    executionProviders: ["wasm"],
    externalData: [{ path: "giga-weights.bin", data: expand(new Uint8Array(binary), manifest) }],
  })
}

export function decode(data, frames, tokens, offset) {
  const words = []
  const stride = tokens.length
  let previous = -1, word
  for (let i = 0; i < frames; i++) {
    let token = 0
    for (let j = 1; j < stride; j++) {
      if (data[i * stride + j] > data[i * stride + token]) token = j
    }
    if (token !== previous && token !== stride - 1) {
      const piece = tokens[token]
      if (piece.startsWith("▁")) {
        if (word) words.push(word)
        word = undefined
      }
      const text = piece.replaceAll("▁", "")
      if (text && text !== "<unk>") {
        const time = offset + i * 0.04
        word ??= { text: "", start: time, end: time, posteriorSum: 0 }
        word.text += text
        // CTC can emit the final period many seconds into silence.
        // Keep its spelling while anchoring playback to the spoken word.
        if (/[\p{L}\p{N}]/u.test(text) || word.text === text) word.end = time + 0.04
        word.posteriorSum += text.length * Math.exp(data[i * stride + token])
      }
    }
    previous = token
  }
  if (word) words.push(word)
  return words
}

export async function prepareRecognizer(assets) {
  const ort = await import(speechAsset(assets, "ort.wasm.min.mjs"))
  ort.env.wasm.wasmPaths = wasmPaths(assets)
  ort.env.wasm.numThreads = 1
  const [model, alphabet] = await Promise.all([load(assets, ort), read(speechAsset(assets, "tokens.txt")).then(r => r.text())])
  const tokens = alphabet.trimEnd().split(/\r?\n/).map(line => line.slice(0, line.lastIndexOf(" ")))
  return async (samples, progress) => {
    const words = []
    const core = 20 * 16000, context = 40000
    for (let start = 0; start < samples.length; start += core) {
      const left = Math.max(0, start - context), right = Math.min(samples.length, start + core + context)
      const { data, frames } = gigaFeatures(normalizeSpeechLevel(samples, left, right))
      if (!frames) break
      const signal = new ort.Tensor("float32", data, [1, 64, frames])
      const length = new ort.Tensor("int64", BigInt64Array.of(BigInt(frames)), [1])
      try {
        const output = await model.run({ [model.inputNames[0]]: signal, [model.inputNames[1]]: length })
        try {
          const scores = output[model.outputNames[0]]
          for (const word of decode(scores.data, scores.dims[1], tokens, left / 16000)) {
            if (word.start >= start / 16000 && word.start < (start + core) / 16000) words.push(word)
          }
        } finally { for (const tensor of Object.values(output)) tensor.dispose() }
      } finally { signal.dispose(); length.dispose() }
      progress(Math.min(1, (start + core) / samples.length))
    }
    return words
  }
}
