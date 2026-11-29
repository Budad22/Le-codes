// All modules and weights are served by this installation. Audio stays in this worker.
let assets
let speechAsset
let recognize
let attribute
let diarize
let speakerReview
let speechRegions
let recognizeSpeech
let diarizeWithoutLongPauses
let transcribeTracks

async function prepare() {
  const [archiveResponse, rangeResponse, asrResponse] = await Promise.all([
    fetch(speechAsset(assets, "sherpa-onnx-wasm-main-speaker-diarization.data")),
    fetch(speechAsset(assets, "embedding-range.json")),
    fetch(speechAsset(assets, "asr.json")),
  ])
  if (!archiveResponse.ok || !rangeResponse.ok) throw Error("Не удалось загрузить модель голосов")
  const archive = await archiveResponse.arrayBuffer()
  const range = await rangeResponse.json()
  const initialized = new Promise((resolve, reject) => {
    self.Module = { locateFile: name => speechAsset(assets, name), getPreloadedPackage: () => archive,
      onRuntimeInitialized: resolve, onAbort: reject }
  })
  importScripts(speechAsset(assets, "sherpa-onnx-speaker-diarization.js"),
                speechAsset(assets, "sherpa-onnx-wasm-main-speaker-diarization.js"))
  await initialized
  delete self.Module.getPreloadedPackage
  diarize = createOfflineSpeakerDiarization(self.Module, {
    segmentation: { pyannote: { model: "./segmentation.onnx", windowShiftRatio: 0.5 } },
    embedding: { model: "./embedding.onnx" },
    clustering: { numClusters: -1, threshold: 0.5 },
    minDurationOn: 0.3, minDurationOff: 0.5,
  })
  const speech = await import("./recognize-ru.mjs")
  transcribeTracks = (await import("./stereo-speech.mjs")).transcribeTracks
  const recognizer = asrResponse.ok ? (await asrResponse.json()).model : "t-one"
  const asr = recognizer === "giga" ? await import("./recognize-giga.mjs") : speech
  recognize = await asr.prepareRecognizer(assets)
  attribute = speech.attribute
  const review = await import("./refine-speakers.mjs")
  speakerReview = await review.prepareSpeakerReview(assets, new Uint8Array(archive, range.offset, range.length))
  const regions = await import("./speech-regions.mjs")
  speechRegions = await regions.prepareSpeechRegions(assets)
  recognizeSpeech = regions.recognizeSpeech
  diarizeWithoutLongPauses = regions.diarizeWithoutLongPauses
}

async function transcribe(samples) {
  const regions = await speechRegions(samples)
  if (!regions.length) return []
  const words = await recognizeSpeech(samples, regions, recognize, fraction => {
    self.postMessage({ progress: "Расшифровываю запись · " + Math.round(100 * fraction) + "%" })
  })
  if (!words.length) return []
  let segments = await diarizeWithoutLongPauses(samples, regions, audio =>
    speakerReview.review(audio, diarize.process(audio), fraction => {
      self.postMessage({ progress: "Сопоставляю голоса · " + Math.round(100 * fraction) + "%" })
    }),
  )
  if (new Set(segments.map(segment => segment.speaker)).size < 2) {
    segments = await speakerReview.separatedVoices(samples, regions) ?? segments
  }
  return attribute(words, segments, samples.length / 16000)
}

self.onmessage = async ({ data }) => {
  try {
    if (data.type === "prepare") {
      assets = data.assets || new URL("./speech-assets/", self.location.href).href
      ;({ speechAsset } = await import("./speech-assets.mjs"))
      await prepare()
      self.postMessage({ ready: true })
    } else if (data.type === "transcribe") {
      let samples = data.samples
      if (data.channels) {
        const turns = await transcribeTracks(data.channels, async (audio, progress) =>
          recognizeSpeech(audio, await speechRegions(audio), recognize, progress), fraction => {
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
