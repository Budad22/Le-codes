import { Wllama } from "@wllama/wllama/esm/index.js"
import wasmUrl from "@wllama/wllama/esm/single-thread/wllama.wasm?url"
import threadedWasmUrl from "@wllama/wllama/esm/multi-thread/wllama.wasm?url"
import "./style.css"
import { meetingText, timestamp } from "./meeting-export.mjs"
import { openNativeMeeting } from "./native-meeting.js"
import { analyzeRemotely, loadRemoteMeeting } from "./remote-meeting.js"
import { usesTopicVerifier } from "./verifier-task.mjs"
import { storeOffline } from "./offline-cache.js"
import comparisonGrammar from "../../../../engine/expectations/comparison.gbnf?raw"
import verificationGrammar from "../../../../engine/expectations/verification.gbnf?raw"
import selectorGrammar from "../../../../engine/expectations/selector.gbnf?raw"
import spansGrammar from "../../../../engine/expectations/spans.gbnf?raw"
import { connectRecording, speechWeightBytes } from "./recording.js"
import { analyze as analyzeMeeting, summarize } from "../../../../engine/expectations/meeting.mjs"

const modelUrl = "https://huggingface.co/Qwen/Qwen2.5-0.5B-Instruct-GGUF/resolve/9217f5db79a29953eb74d5343926648285ec7e67/qwen2.5-0.5b-instruct-q4_0.gguf"
const modelBytes = 428730208
const prepare = document.querySelector("#prepare")
const analyze = document.querySelector("#analyze")
const dialog = document.querySelector("#dialog")
const progress = document.querySelector("#progress")
const timing = document.querySelector("#timing")
const result = document.querySelector("#result")

const mode = document.querySelector("#mode")
const weightsInput = document.querySelector("#weights")
const summary = document.querySelector("#summary")
const saveMeeting = document.querySelector("#save-meeting")
const cancel = document.querySelector("#cancel")
const pageParams = new URL(location.href).searchParams
const deviceRuntime = pageParams.get("device") === "1"
const remoteMode = deviceRuntime && pageParams.get("remote") === "1"
const remoteKey = document.querySelector("#remote-key")
let remoteEndpoint
let recordingBusy = false
const canAnalyze = () => !recordingBusy && (remoteMode ? Boolean(remoteEndpoint && remoteKey.value.trim()) : Boolean(model))
remoteKey.addEventListener("input", () => { analyze.disabled = !canAnalyze() })
let generation
cancel.addEventListener("click", () => generation?.abort())
let revision = 0
let recordedTurns
let assessment
let localTextBytes = 0
let gpuRuntime = false
let selectorLoaded = false
let verifierLoaded = false
let topicVerifierLoaded = false
const times = document.querySelector("#speaker-times")
function showTimes(turns) {
  times.replaceChildren(...turns.flatMap(t => {
    const button = document.createElement("button")
    button.type = "button"
    button.textContent = timestamp(t.startMs) + "–" + timestamp(t.endMs) + " " + t.speakerId +
      (t.overlap ? " · голоса перекрываются" : "") + (t.uncertain ? " · проверьте говорящего" : "") +
      (t.splitNegation ? " · проверьте границу фразы с «не»" : "")
    button.onclick = () => speech.play(t)
    const review = (t.reviewWords || []).map(word => {
      const hint = document.createElement("button")
      hint.type = "button"
      hint.textContent = "Переслушать «" + word.text + "»"
      hint.onclick = () => speech.play({ startMs: Math.max(0, word.startMs - 400), endMs: word.endMs + 400 })
      return hint
    })
    return [button, ...review]
  }))
}
const speech = connectRecording({
  canPrepare: () => localTextBytes + speechWeightBytes <= 2_500_000_000,
  onBusy(value) {
    recordingBusy = value
    mode.disabled = Boolean(model) || value
    prepare.disabled = Boolean(model) || value
    dialog.disabled = value
    analyze.disabled = !canAnalyze()
    summary.disabled = value
  },
  onTurns(turns) {
    recordedTurns = undefined
    dialog.value = turns.map(t => t.speakerId + ": " + t.text).join("\n")
    dialog.dispatchEvent(new Event("input"))
    recordedTurns = turns
    showTimes(turns)
    if (turns.length && model && !remoteMode) document.querySelector("form").requestSubmit(analyze)
  },
})
const saveOffline = document.querySelector("#save-offline")
saveOffline.onclick = async () => {
  const status = document.querySelector("#offline-status")
  saveOffline.disabled = true
  try {
    const speechReady = await storeOffline(percent => { status.textContent = "Сохраняю на устройстве · " + percent + "%" })
    status.textContent = speechReady
      ? "Приложение и модели речи доступны без сети. GGUF открывается из файлов телефона."
      : "Приложение сохранено для работы с текстом без сети. GGUF открывается из файлов телефона."
  } catch (e) {
    saveOffline.disabled = false
    status.textContent = e.message
  }
}
mode.addEventListener("change", () => {
  const meeting = mode.value === "meeting"
  document.querySelector("#recording").hidden = !meeting
  document.querySelector("#offline").hidden = !meeting
  saveMeeting.hidden = !meeting
  saveMeeting.disabled = !dialog.value.trim()
  summary.hidden = !meeting
  summary.disabled = !meeting
  document.querySelector("#weights-label").hidden = !meeting
  document.querySelector("#probe-description").hidden = meeting
  document.querySelector("label[for=dialog]").textContent = meeting ? "Расшифровка разговора" : "Тестовый диалог"
  dialog.placeholder = meeting ? "Каждая реплика с новой строки, например А: Текст реплики" : "Вставьте короткий вымышленный диалог"
  if (meeting) dialog.removeAttribute("maxlength")
  else dialog.maxLength = 500
  analyze.textContent = meeting ? "Найти расхождения" : "Извлечь день недели"
})
if (location.hash === "#meeting" || deviceRuntime) {
  mode.value = "meeting"
  mode.dispatchEvent(new Event("change"))
  if (deviceRuntime) {
    mode.closest("label").hidden = true
    document.querySelector("#offline").hidden = true
    document.querySelector("#weights-label").hidden = true
  }
  if (remoteMode) {
    prepare.hidden = true
    document.querySelector("#remote-settings").hidden = false
    analyze.textContent = "Найти расхождения на сервере"
    loadRemoteMeeting().then(endpoint => {
      remoteEndpoint = endpoint
      analyze.disabled = !canAnalyze()
    }).catch(error => { progress.textContent = error.message })
  }
}
dialog.addEventListener("input", () => {
  saveMeeting.disabled = !dialog.value.trim()
  revision++
  assessment = undefined
  if (recordedTurns) {
    const lines = dialog.value.split(/\r?\n/)
    const edits = lines.flatMap((line, index) => {
      const turn = recordedTurns[index]
      return turn && line !== turn.speakerId + ": " + turn.text ? [index] : []
    })
    if (lines.length !== recordedTurns.length || edits.length > 1) recordedTurns = undefined
    else if (edits.length) {
      const i = edits[0], colon = lines[i].indexOf(":")
      if (colon < 1 || !lines[i].slice(colon + 1).trim()) recordedTurns = undefined
      else recordedTurns[i] = { ...recordedTurns[i], speakerId: lines[i].slice(0, colon).trim(),
        text: lines[i].slice(colon + 1).trim(), reviewWords: [], splitNegation: false }
    }
    showTimes(recordedTurns ?? [])
  }
  result.textContent = ""
  timing.textContent = ""
})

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
  mode.disabled = true
  weightsInput.disabled = true
  progress.textContent = "Проверяю кеш и запускаю WASM…"

  speech.setDisabled(true)
  let candidate
  try {
    if (deviceRuntime) {
      const params = new URLSearchParams(location.hash.slice(1))
      model = await openNativeMeeting(params.get("key"), Number(params.get("engine")))
      selectorLoaded = true
      verifierLoaded = true
      topicVerifierLoaded = model.topicVerifier
      analyze.disabled = false
      summary.disabled = false
      progress.textContent = "Модель готова · Android CPU"
      return
    }
    if (mode.value === "probe" && (!window.isSecureContext || !navigator.storage?.getDirectory)) {
      throw new Error("WebView не предоставляет защищённое хранилище OPFS")
    }

    candidate = new Wllama(
      {
        "single-thread/wllama.wasm": new URL(wasmUrl, location.href).href,
        "multi-thread/wllama.wasm": new URL(threadedWasmUrl, location.href).href,
      },
      { suppressNativeLog: true },
    )
    let source
    if (mode.value === "meeting") {
      const selection = Array.from(weightsInput.files)
      const adapter = selection.find(f => f.name === "meeting-adapter.gguf")
      const verifiers = selection.filter(f => ["meeting-verifier.gguf", "meeting-topic-verifier.gguf"].includes(f.name))
      if (verifiers.length > 1) throw Error("Выберите один адаптер проверки расхождений.")
      const [verifier] = verifiers
      if (verifier && !adapter) throw Error("Добавьте файл meeting-adapter.gguf для поиска расхождений.")
      const files = selection.filter(f => f !== adapter && f !== verifier).sort((a, b) => a.name.localeCompare(b.name))
      if (!files.length) throw new Error("Выберите файл модели или все части GGUF")
      const textBytes = selection.reduce((size, file) => size + file.size, 0)
      if (textBytes + speech.allocatedBytes > 2_500_000_000) {
        throw new Error("Общий размер весов превышает 2,5 ГБ")
      }
      progress.textContent = "Открываю модель анализа разговора…"
      const threads = window.crossOriginIsolated ? Math.min(4, navigator.hardwareConcurrency || 1) : 1
      if (await navigator.gpu?.requestAdapter().catch(() => null)) {
        try {
          const { loadGpu } = await import("./gpu-meeting.js")
          candidate = await loadGpu(files, threads, adapter, verifier)
          selectorLoaded = Boolean(adapter)
          verifierLoaded = Boolean(verifier)
          topicVerifierLoaded = await usesTopicVerifier(verifier)
          gpuRuntime = true
        } catch (error) {
          console.warn("WebGPU initialization failed", error)
        }
      }
      if (adapter && !gpuRuntime) throw Error("Для поиска расхождений нужен WebGPU. Расшифровка и саммари доступны в разделе записи.")
      if (!gpuRuntime) await candidate.loadModel(files, { n_ctx: 4096, n_threads: threads, n_batch: 128 })
      localTextBytes = textBytes
      source = (selectorLoaded ? "дообученная модель · " : "веса открыты с устройства · ") + (gpuRuntime ? "WebGPU" :
        candidate.isMultithread() ? "потоков WASM: " + threads : "один поток WASM")
    } else {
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
      source = cached ? "копия весов найдена в OPFS" : "первая загрузка"
    }
    model = candidate
    progress.textContent = `Модель готова за ${secondsSince(started)} с · ${source}`
    analyze.disabled = false
    summary.disabled = mode.value !== "meeting"
  } catch (error) {
    await candidate?.exit().catch(() => {})
    progress.textContent = `Подготовка не удалась: ${error.message ?? String(error)}`
    prepare.disabled = false
    mode.disabled = false
    weightsInput.disabled = false
  } finally {
    speech.setDisabled(false)
  }
})

function getTurns(text) {
  return recordedTurns ?? text.split(/\r?\n/).filter(line => line.trim()).map((line, index) => {
    const colon = line.indexOf(":")
    if (colon < 1) throw new Error(`Укажите говорящего в строке ${index + 1}`)
    return { id: index + 1, speakerId: line.slice(0, colon).trim(), text: line.slice(colon + 1).trim() }
  })
}

saveMeeting.onclick = () => {
  try {
    const content = meetingText(getTurns(dialog.value.trim()), revision, assessment)
    const url = URL.createObjectURL(new Blob([content], { type: "text/plain;charset=utf-8" }))
    const link = document.createElement("a")
    link.href = url
    link.download = "Разговор-" + new Date().toISOString().slice(0, 10) + ".txt"
    link.click()
    setTimeout(() => URL.revokeObjectURL(url), 1000)
  } catch (error) { timing.textContent = error.message }
}

document.querySelector("form").addEventListener("submit", async (event) => {
  event.preventDefault()
  const text = dialog.value.trim()
  const wantSummary = event.submitter === summary
  if (!text || (!wantSummary && (!canAnalyze() || analyze.disabled))) return
  const started = performance.now()
  analyze.disabled = true
  summary.disabled = true
  speech.setDisabled(true)
  dialog.disabled = true
  remoteKey.disabled = true
  timing.textContent = remoteMode && !wantSummary ? "Анализирую на сервере…" : "Локальная обработка…"
  result.textContent = ""

  try {
    if (mode.value === "meeting") {
      generation = new AbortController()
      cancel.hidden = false
      const turns = getTurns(text)
      const complete = (messages, { maxTokens, stage, format }) => {
        timing.textContent = stage + "…"
        generation.signal.throwIfAborted()
        let generated = 0
        return model.createChatCompletion(messages, {
          nPredict: maxTokens,
          ...(gpuRuntime || deviceRuntime ? { grammar: ({ verify: verificationGrammar, select: selectorGrammar, spans: spansGrammar,
            pair: 'root ::= "0" | "1"', topicPair: 'root ::= [0-8]', resolution: 'root ::= "0" | "1"' })[format] || comparisonGrammar,
            adapterId: ({ select: 0, pair: 1, topicPair: 1 })[format] } : {}),
          sampling: { temp: 0 },
          abortSignal: generation.signal,
          onNewToken() {
            generated++
            if (generated % 16 === 0) timing.textContent = `${stage} · ${generated} токенов`
          },
        })
      }
      if (wantSummary) {
        const report = summarize(turns, revision, remoteMode ? undefined : assessment)
        const sections = [["summary", "Ключевые реплики"], ["decisions", "Явные согласования"], ["open", "Открытые вопросы"]]
        result.textContent = sections.map(([key, title]) => {
          const lines = report[key].map(item => `${item.text} [${item.turnIds.join(", ")}]`)
          return [title, ...(lines.length ? lines : ["В тексте не выделено"])].join("\n")
        }).join("\n\n")
      } else {
        const report = remoteMode
          ? await analyzeRemotely(remoteEndpoint, remoteKey.value.trim(), turns, revision, generation.signal)
          : await analyzeMeeting(turns, revision, complete, {
            selector: selectorLoaded, verifier: verifierLoaded, topicVerifier: topicVerifierLoaded, includeResolved: true,
          })
        assessment = report
        if (!report.candidates.length) result.textContent = "Открытых расхождений не найдено"
        for (const card of [...report.candidates, ...(report.resolved ?? [])]) {
          const block = document.createElement("section")
          const topic = document.createElement("h3")
          topic.textContent = card.topic[0].toLocaleUpperCase("ru") + card.topic.slice(1) +
            (card.agreement ? " · договорились" : "")
          const explanation = document.createElement("strong")
          explanation.textContent = card.explanation
          block.append(topic)
          if (card.problem) {
            const problem = document.createElement("p")
            problem.textContent = card.problem
            block.append(problem)
          }
          block.append(explanation)
          for (const turn of card.agreement ? [...card.evidence, card.agreement] : card.evidence) {
            const line = document.createElement("div")
            if (turn === card.agreement) line.append("Согласование. ")
            if (turn.startMs != null) {
              const play = document.createElement("button")
              play.type = "button"
              play.textContent = "Слушать " + timestamp(turn.startMs)
              play.title = "Послушать цитату с контекстом до и после неё"
              play.onclick = () => speech.play({ startMs: Math.max(0, turn.startMs - 1500), endMs: turn.endMs + 750 })
              line.append(play, " ")
            }
            line.append(turn.speakerId + ": " + turn.text)
            block.append(line)
          }
          if (!card.agreement) block.append(card.question)
          result.append(block)
        }
      }
    } else {
      const answer = await model.createChatCompletion([
        {
          role: "system",
          content: "Извлеки день недели, о котором говорят участники диалога. Ответь одним словом по-русски.",
        },
        { role: "user", content: text },
      ], { nPredict: 16, sampling: { temp: 0 } })

      result.textContent = answer.trim() || "Модель вернула пустой ответ"
    }
    timing.textContent = wantSummary ? "Саммари составлено из исходных реплик" : `Генерация за ${secondsSince(started)} с`
  } catch (error) {
    timing.textContent = generation?.signal.aborted ? "Анализ остановлен" : `Генерация не удалась: ${error.message}`
  } finally {
    cancel.hidden = true
    generation = undefined
    summary.disabled = mode.value !== "meeting"
    speech.setDisabled(false)
    dialog.disabled = false
    remoteKey.disabled = false
    analyze.disabled = !canAnalyze()
  }
})

function secondsSince(started) {
  return ((performance.now() - started) / 1000).toFixed(1)
}
