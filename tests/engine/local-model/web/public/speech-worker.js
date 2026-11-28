// All modules and weights are served by this installation. Audio stays in this worker.
const assets = new URL("./speech-assets/", self.location.href).href
let recognize
let attribute
let diarize
let reviewSpeakers
let transcribeTracks

async function prepare() {
  const [archiveResponse, rangeResponse, asrResponse] = await Promise.all([
    fetch(assets + "sherpa-onnx-wasm-main-speaker-diarization.data"),
    fetch(assets + "embedding-range.json"),
    fetch(assets + "asr.json"),
  ])
  if (!archiveResponse.ok || !rangeResponse.ok) throw Error("Не удалось загрузить модель голосов")
  const archive = await archiveResponse.arrayBuffer()
  const range = await rangeResponse.json()
  const initialized = new Promise((resolve, reject) => {
    self.Module = { locateFile: name => assets + name, getPreloadedPackage: () => archive,
      onRuntimeInitialized: resolve, onAbort: reject }
  })
  importScripts(assets + "sherpa-onnx-speaker-diarization.js",
                assets + "sherpa-onnx-wasm-main-speaker-diarization.js")
  await initialized
  delete self.Module.getPreloadedPackage
  diarize = createOfflineSpeakerDiarization(self.Module, {
    segmentation: { pyannote: { model: "./segmentation.onnx", windowShiftRatio: 0.5 } },
    embedding: { model: "./embedding.onnx" },
    clustering: { numClusters: 2, threshold: 0.5 },
    minDurationOn: 0.3, minDurationOff: 0.5,
  })
  const speech = await import("./recognize-ru.mjs")
  transcribeTracks = (await import("./stereo-speech.mjs")).transcribeTracks
  const recognizer = asrResponse.ok ? (await asrResponse.json()).model : "t-one"
  const asr = recognizer === "giga" ? await import("./recognize-giga.mjs") : speech
  recognize = await asr.prepareRecognizer(assets)
  attribute = speech.attribute
  const review = await import("./refine-speakers.mjs")
  reviewSpeakers = await review.prepareSpeakerReview(assets, new Uint8Array(archive, range.offset, range.length))
}

async function transcribe(samples) {
  const segments = await reviewSpeakers(samples, diarize.process(samples), fraction => {
    self.postMessage({ progress: "Сопоставляю голоса · " + Math.round(100 * fraction) + "%" })
  })
  const words = await recognize(samples, fraction => {
    self.postMessage({ progress: "Расшифровываю запись · " + Math.round(100 * fraction) + "%" })
  })
  return attribute(words, segments, samples.length / 16000)
}

self.onmessage = async ({ data }) => {
  try {
    if (data.type === "prepare") {
      await prepare()
      self.postMessage({ ready: true })
    } else if (data.type === "transcribe") {
      let samples = data.samples
      if (data.channels) {
        const turns = await transcribeTracks(data.channels, recognize, fraction => {
          self.postMessage({ progress: "Расшифровываю две дорожки · " + Math.round(100 * fraction) + "%" })
        })
        if (turns) { self.postMessage({ turns }); return }
        const [left, right] = data.channels
        for (let i = 0; i < left.length; i++) left[i] = (left[i] + right[i]) / 2
        samples = left
      }
      self.postMessage({ turns: await transcribe(samples) })
    }
  } catch (err) {
    self.postMessage({ error: err?.message || String(err) })
  }
}
