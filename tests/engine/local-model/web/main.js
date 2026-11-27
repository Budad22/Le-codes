import { Wllama } from "@wllama/wllama/esm/index.js"
import wasmUrl from "@wllama/wllama/esm/single-thread/wllama.wasm?url"
import "./style.css"

const modelUrl = "https://huggingface.co/Qwen/Qwen2.5-0.5B-Instruct-GGUF/resolve/9217f5db79a29953eb74d5343926648285ec7e67/qwen2.5-0.5b-instruct-q4_0.gguf"
const modelBytes = 428730208
const prepare = document.querySelector("#prepare")
const analyze = document.querySelector("#analyze")
const dialog = document.querySelector("#dialog")
const progress = document.querySelector("#progress")
const timing = document.querySelector("#timing")
const result = document.querySelector("#result")

let model

function connectBridge() {
  const bridge = window.lecodes
  if (!bridge) return false

  bridge.onMessage = (data) => {
    if (data?.type === "probe:ping") {
      bridge.postMessage({ type: "probe:pong", request: data.request })
    }
  }
  bridge.postMessage({ type: "probe:ready" })
  return true
}

// Some hosts attach the bridge after executing the page's scripts.
if (!connectBridge()) {
  let bridgeAttempts = 0
  const bridgeTimer = setInterval(() => {
    if (connectBridge() || ++bridgeAttempts >= 100) clearInterval(bridgeTimer)
  }, 50)
}

prepare.addEventListener("click", async () => {
  const started = performance.now()
  prepare.disabled = true
  progress.textContent = "Проверяю кеш и запускаю WASM…"

  let candidate
  try {
    if (!window.isSecureContext || !navigator.storage?.getDirectory) {
      throw new Error("WebView не предоставляет защищённое хранилище OPFS")
    }

    candidate = new Wllama(
      { "single-thread/wllama.wasm": new URL(wasmUrl, location.href).href },
      { suppressNativeLog: true },
    )
    const cache = candidate.cacheManager
    let weights = await cache.open(modelUrl)
    const cached = weights?.size === modelBytes
    if (!cached) {
      await cache.download(modelUrl, {
        progressCallback: ({ loaded }) => {
          progress.textContent = `Загрузка весов · ${Math.round(loaded * 100 / modelBytes)}%`
        },
      })
      weights = await cache.open(modelUrl)
    }
    if (weights?.size !== modelBytes) throw new Error("Файл весов загружен не полностью")

    progress.textContent = "Открываю веса в WASM…"
    await candidate.loadModel([weights], { n_ctx: 1024, n_threads: 1 })

    model = candidate
    const source = cached ? "копия весов найдена в OPFS" : "первая загрузка"
    progress.textContent = `Модель готова за ${secondsSince(started)} с · ${source}`
    analyze.disabled = false
  } catch (error) {
    await candidate?.exit().catch(() => {})
    progress.textContent = `Подготовка не удалась: ${error.message ?? String(error)}`
    prepare.disabled = false
  }
})

document.querySelector("form").addEventListener("submit", async (event) => {
  event.preventDefault()
  const text = dialog.value.trim()
  if (!model || analyze.disabled || !text) return

  const started = performance.now()
  analyze.disabled = true
  dialog.disabled = true
  timing.textContent = "Локальная генерация…"
  result.textContent = ""

  try {
    const answer = await model.createChatCompletion([
      {
        role: "system",
        content: "Извлеки день недели, о котором говорят участники диалога. Ответь одним словом по-русски.",
      },
      { role: "user", content: text },
    ], { nPredict: 16, sampling: { temp: 0 } })

    result.textContent = answer.trim() || "Модель вернула пустой ответ"
    timing.textContent = `Генерация за ${secondsSince(started)} с`
  } catch (error) {
    timing.textContent = `Генерация не удалась: ${error.message}`
  } finally {
    dialog.disabled = false
    analyze.disabled = false
  }
})

function secondsSince(started) {
  return ((performance.now() - started) / 1000).toFixed(1)
}
