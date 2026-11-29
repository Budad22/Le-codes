import { speechCapture } from "../../tests/engine/local-model/web/hearing-capture.mjs"
import { findOpenChoices } from "../../src/meeting/hearing-summary.ts"
import { groundedPoints } from "./recap-points.mjs"
import { sha256 } from "@noble/hashes/sha256"
import { Wllama } from "@wllama/wllama"

const bridge = window.lecodes
let job, audio, recognizer, textModel
const ownedUrls = new Set()
function localUrl(blob) {
  const url = URL.createObjectURL(blob)
  ownedUrls.add(url)
  return url
}
const send = (id, type, fields = {}) => bridge.postMessage({ id, type, ...fields })
const report = (id, text) => send(id, "progress", { text })

async function cachedBlob(part, signal) {
  let cache
  try { cache = await globalThis.caches?.open("sudpom-model-v1") } catch { /* Storage can be disabled by the host. */ }
  const hit = await cache?.match(part.url).catch(() => undefined)
  if (hit) {
    const blob = await hit.blob()
    if (blob.size === part.size) return blob
    await cache.delete(part.url)
  }
  const response = await fetch(part.url, { signal, credentials: "omit" })
  if (!response.ok) throw Error("model_download")
  const blob = await response.blob()
  if (blob.size !== part.size) throw Error("model_download")
  if (part.sha) {
    const chunk = 8 * 1024 * 1024
    let digest
    if (blob.size <= chunk && globalThis.crypto?.subtle) {
      digest = await crypto.subtle.digest("SHA-256", await blob.arrayBuffer())
    } else {
      const hash = sha256.create()
      for (let start = 0; start < blob.size; start += chunk) {
        if (signal.aborted) throw new DOMException("Отменено", "AbortError")
        hash.update(new Uint8Array(await blob.slice(start, start + chunk).arrayBuffer()))
      }
      digest = hash.digest()
    }
    if (Array.from(new Uint8Array(digest), n => n.toString(16).padStart(2, "0")).join("") !== part.sha) throw Error("model_download")
  }
  await cache?.put(part.url, new Response(blob)).catch(() => {})
  return blob
}

async function recognize(msg, signal) {
  if (!recognizer) {
    const urls = {}
    let loaded = 0
    const total = Object.values(msg.resources).flat().reduce((n, p) => n + p.size, 0)
    try {
      for (const [name, parts] of Object.entries(msg.resources)) {
        const blobs = []
        for (const part of parts) {
          if (signal.aborted) throw new DOMException("Отменено", "AbortError")
          blobs.push(await cachedBlob(part, signal))
          loaded += part.size
          report(msg.id, "Подготавливаем модель речи · " + Math.round(100 * loaded / total) + "%")
        }
        const type = /\.m?js$/.test(name) ? "text/javascript" : name.endsWith(".wasm") ? "application/wasm" : "application/octet-stream"
        urls[name] = localUrl(new Blob(blobs, { type }))
      }
      if (signal.aborted) throw new DOMException("Отменено", "AbortError")
      const worker = localUrl(new Blob([msg.worker], { type: "text/javascript" }))
      recognizer = speechCapture(worker, urls)
    } catch (e) {
      Object.values(urls).forEach(url => { URL.revokeObjectURL(url); ownedUrls.delete(url) })
      throw e
    }
  }
  return recognizer.transcribe(msg.file, text => report(msg.id, text))
}

async function summarize(msg, signal) {
  if (!textModel) {
    report(msg.id, "Подготавливаем модель пересказа…")
    const wasm = await cachedBlob(msg.wasm, signal)
    const weights = await cachedBlob(msg.weights, signal)
    if (signal.aborted) throw new DOMException("Отменено", "AbortError")
    const runtime = new Wllama({ "single-thread/wllama.wasm": localUrl(new Blob([wasm], { type: "application/wasm" })) }, { suppressNativeLog: true })
    try { await runtime.loadModel([weights], { n_ctx: 4096, n_threads: 1, n_batch: 128 }) }
    catch (e) { await runtime.exit().catch(() => {}); throw e }
    if (signal.aborted) { await runtime.exit(); throw new DOMException("Отменено", "AbortError") }
    textModel = runtime
  }
  if (signal.aborted) throw new DOMException("Отменено", "AbortError")
  report(msg.id, "Составляем пересказ на устройстве…")
  const points = []
  const openChoices = findOpenChoices(msg.turns)
  let group = [], length = 0
  async function summarizeGroup() {
    if (!group.length) return
    if (signal.aborted) throw new DOMException("Отменено", "AbortError")
    const source = group.map(turn => turn.text.trim()).join("\n")
    const sourceIds = [...new Set(group.map(turn => turn.id))]
    const choices = openChoices.filter(choice => choice.turnIds.every(id => sourceIds.includes(id)))
    if (choices.length && sourceIds.every(id => choices.some(choice => choice.turnIds.includes(id)))) {
      points.push(...choices.map(choice => ({ text: choice.summary, turnIds: choice.turnIds })))
      group = []
      length = 0
      return
    }
    const text = (await textModel.createChatCompletion([
      { role: "system", content: "Составь краткое содержание фрагмента по-русски. Одним-двумя предложениями своими словами передай, что произошло, какие позиции и решения прозвучали. Пиши от третьего лица. Сохрани отрицания. Не дополняй оборванные фразы. Не цитируй диалог." },
      { role: "user", content: "Да, ну, ключи уже передали, а вот акт пока где-то.\nАкт посмотрю завтра, он у меня." },
      { role: "assistant", content: "Ключи переданы. Акт у собеседника, он планирует проверить его завтра." },
      { role: "user", content: source },
    ], { nPredict: 112, sampling: { temp: 0 }, abortSignal: signal })).trim()
    const numbers = source.match(/\d+/g) ?? []
    const generatedNumbers = new Set(text.match(/\d+/g) ?? [])
    const supported = text.length >= 10 && text.length <= 600 && /[а-яё]{3}/iu.test(text)
      && !/(?:участник|говорящий)\s*\d|^(?:ключи переданы|акт у собеседника)|<\|/iu.test(text)
      && /[.!?…]$/u.test(text) && (text.match(/\d+/g) ?? []).every(n => numbers.includes(n))
    if (supported) {
      points.push({ text, turnIds: sourceIds })
      // Keep dated and numbered facts omitted by the model linked to their own turn.
      points.push(...groundedPoints(group, choices).filter(point =>
        (point.text.match(/\d+/g) ?? []).some(number => !generatedNumbers.has(number))))
    } else points.push(...groundedPoints(group, choices))
    group = []
    length = 0
  }
  for (const turn of msg.turns) {
    const fragments = turn.text.match(/.{1,1200}(?:\s|$)|.{1,1200}/gsu) ?? []
    for (const fragment of fragments) {
      if (group.length === 8 || length + fragment.length > 1200) await summarizeGroup()
      group.push({ ...turn, text: fragment })
      length += fragment.length
    }
  }
  await summarizeGroup()
  return { summary: points.map(p => p.text).join("\n"), summaryPoints: points, questions: [] }
}

bridge.onMessage = async msg => {
  if (msg.type === "ping") { send(0, "ready"); return }
  if (msg.type === "dispose") {
    job?.controller.abort()
    audio = undefined
    recognizer?.cancel()
    recognizer = undefined
    await textModel?.exit().catch(() => {})
    textModel = undefined
    ownedUrls.forEach(url => URL.revokeObjectURL(url))
    ownedUrls.clear()
    return
  }
  if (msg.type === "cancel") {
    if (job?.id === msg.id) { job.controller.abort(); recognizer?.cancel() }
    if (audio?.id === msg.id) audio = undefined
    return
  }
  if (msg.type === "audio-start") {
    audio = { id: msg.id, size: msg.size, parts: [], received: 0 }
    return
  }
  if (msg.type === "audio-chunk") {
    if (audio?.id !== msg.id || audio.received !== msg.offset) return
    const chunk = Uint8Array.from(atob(msg.data), ch => ch.charCodeAt(0))
    audio.parts.push(chunk)
    audio.received += chunk.length
    return
  }
  if (msg.type !== "speech" && msg.type !== "summary") return
  if (job) { send(msg.id, "error", { code: "busy" }); return }
  const controller = new AbortController()
  job = { id: msg.id, controller }
  try {
    let result
    if (msg.type === "speech") {
      if (audio?.id !== msg.id || audio.received !== audio.size) throw Error("invalid_audio")
      msg.file = new Blob(audio.parts)
      audio = undefined
      result = await recognize(msg, controller.signal)
    } else result = await summarize(msg, controller.signal)
    if (!controller.signal.aborted) send(msg.id, "result", { result })
  } catch (e) {
    if (!controller.signal.aborted) send(msg.id, "error", { code: e.name === "EncodingError" || e.message === "invalid_audio" ? "invalid_audio"
      : e.message?.includes("одного часа") ? "audio_too_long_local" : "device_model_failed" })
  } finally { job = undefined }
}
send(0, "ready")
