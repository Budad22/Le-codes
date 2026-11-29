import { hasSeparateTracks } from "./public/stereo-speech.mjs"

export function speechCapture(workerUrl = new URL("./speech-worker.js", document.baseURI), assets) {
  let current

  function reset() {
    current?.worker.terminate()
    current?.reject?.(new DOMException("Отменено", "AbortError"))
    current = undefined
  }

  function ready(onProgress) {
    if (current) return current
    const worker = new Worker(workerUrl)
    const state = { worker }
    current = state
    state.ready = new Promise((resolve, reject) => {
      state.reject = reject
      worker.onerror = () => { reject(new Error("Не удалось открыть модель речи.")); reset() }
      worker.onmessage = ({ data }) => {
        if (data.error) { reject(new Error(data.error)); reset() }
        else if (data.ready) { state.reject = undefined; resolve() }
        else if (data.progress) onProgress(data.progress)
      }
    })
    worker.postMessage({ type: "prepare", assets })
    return state
  }

  async function transcribe(file, onProgress) {
    if (!file.size) throw new Error("Аудиофайл пуст.")
    if (file.size > 96 * 1024 * 1024) throw new Error("Выбери файл до 96 МБ.")
    const state = ready(onProgress)
    onProgress("Открываю модель речи…")
    await state.ready
    onProgress("Читаю аудио…")
    const audio = new AudioContext({ sampleRate: 16000 })
    let decoded
    try {
      decoded = await audio.decodeAudioData(await file.arrayBuffer())
    } finally { await audio.close() }
    if (state !== current) throw new DOMException("Отменено", "AbortError")
    if (decoded.duration > 3600) throw new Error("Выбери запись до одного часа.")
    const complete = new Promise((resolve, reject) => {
      state.reject = reject
      state.worker.onerror = () => { reject(new Error("Распознавание остановилось.")); reset() }
      state.worker.onmessage = ({ data }) => {
        if (data.error) { reject(new Error(data.error)); reset() }
        else if (data.progress) onProgress(data.progress)
        else if (Array.isArray(data.turns)) { state.reject = undefined; resolve(data.turns) }
      }
    })
    if (decoded.numberOfChannels === 2 && hasSeparateTracks(decoded.getChannelData(0), decoded.getChannelData(1))) {
      const channels = [decoded.getChannelData(0).slice(), decoded.getChannelData(1).slice()]
      state.worker.postMessage({ type: "transcribe", channels }, channels.map(channel => channel.buffer))
    } else {
      const samples = new Float32Array(decoded.length)
      for (let channel = 0; channel < decoded.numberOfChannels; channel++) {
        const values = decoded.getChannelData(channel)
        for (let i = 0; i < samples.length; i++) samples[i] += values[i] / decoded.numberOfChannels
      }
      state.worker.postMessage({ type: "transcribe", samples }, [samples.buffer])
    }
    return complete
  }

  return { transcribe, cancel: reset }
}

export async function recordAudio(isActive) {
  const stream = await navigator.mediaDevices.getUserMedia({
    audio: { channelCount: { ideal: 2 }, echoCancellation: false, noiseSuppression: false, autoGainControl: false },
  })
  const release = () => stream.getTracks().forEach(track => track.stop())
  if (!isActive()) { release(); throw new DOMException("Отменено", "AbortError") }
  try {
    const recorder = new MediaRecorder(stream, { audioBitsPerSecond: 96000 })
    const chunks = []
    const result = new Promise((resolve, reject) => {
      recorder.ondataavailable = ({ data }) => { if (data.size) chunks.push(data) }
      recorder.onerror = () => { release(); reject(new Error("Запись прервалась.")) }
      recorder.onstop = () => {
        release()
        resolve(new Blob(chunks, { type: recorder.mimeType }))
      }
    })
    let limit
    const stop = () => { if (recorder.state === "recording") recorder.stop() }
    recorder.start(1000)
    limit = setTimeout(stop, 60 * 60 * 1000)
    return { stop, result: result.finally(() => clearTimeout(limit)) }
  } catch (error) { release(); throw error }
}
