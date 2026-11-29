import { speechCapture } from "../tests/engine/local-model/web/hearing-capture.mjs"

const bridge = window.lecodes
const workerUrl = new URL("../tests/engine/local-model/web/public/speech-worker.js", import.meta.url)
const speech = speechCapture(workerUrl)
let current

if (bridge) {
  bridge.onMessage = async message => {
    if (message?.type === "ping") {
      bridge.postMessage({ type: "ready" })
      return
    }
    if (message?.type === "cancel" && current?.id === message.id) {
      current.controller.abort()
      speech.cancel()
      current = undefined
      return
    }
    if (message?.type !== "transcribe" || current) return
    const { id } = message
    const controller = new AbortController()
    current = { id, controller }
    const send = payload => {
      if (current?.controller === controller) bridge.postMessage({ id, ...payload })
    }
    try {
      const source = new URL(message.url)
      if (source.origin !== location.origin) throw new Error("invalid_audio")
      const model = new URL("speech-assets/asr.json", workerUrl)
      if (!(await fetch(model, { signal: controller.signal })).ok) throw new Error("model_missing")
      const response = await fetch(source, { cache: "no-store", signal: controller.signal })
      if (!response.ok) throw new Error("invalid_audio")
      const recording = await response.blob()
      send({ type: "received" })
      const turns = await speech.transcribe(recording, text => send({ type: "progress", text }))
      send({ type: "result", turns })
    } catch (error) {
      send({ type: "error", code: error.message })
    } finally {
      if (current?.controller === controller) current = undefined
    }
  }
  bridge.postMessage({ type: "ready" })
}
