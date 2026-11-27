import type { TranscribeAudioFile, Turn } from "../contracts/meeting-engine"
import { caption, demoRow, sectionTitle } from "./notebook"

function message(cause: unknown) {
  const code = cause instanceof Error ? cause.message : cause
  if (code === "denied") return "Разрешите доступ к микрофону в настройках телефона."
  if (code === "noSpeech") return "Речь не распознана. Попробуйте ещё раз."
  if (code === "unavailable") return "Русская офлайн-диктовка недоступна на этом телефоне."
  return "Не удалось обработать звук. Попробуйте ещё раз."
}

export function audioInput(
  fill: (turns: readonly Turn[]) => void,
  transcribe?: TranscribeAudioFile,
) {
  const mobile = device.platform === "android" || device.platform === "ios"
  const canRecord = mobile && AudioRecorder.supported
  const dictation = mobile && SpeechRecognizer.supported
  const state = signal<"idle" | "starting" | "recording" | "busy" | "dictating" | "finishing">("idle")
  const status = signal("")
  const audio = signal<File | null>(null)
  const playing = signal(false)
  let player: AudioPlayer | undefined
  let recorder: AudioRecorder | undefined
  let speech: SpeechRecognizer | undefined
  let version = 0

  function stopPlayback() {
    player?.stop()
    player = undefined
    playing.value = false
  }

  function cancel() {
    version++
    const activeSpeech = speech
    speech = undefined
    activeSpeech?.abort()
    const activeRecorder = recorder
    recorder = undefined
    activeRecorder?.cancel()
    state.value = "idle"
    status.value = ""
    stopPlayback()
  }

  const close = () => {
    cancel()
    audio.value = null
  }

  async function start() {
    if (!canRecord || state.value !== "idle") return
    const current = new AudioRecorder()
    recorder = current
    const operation = ++version
    stopPlayback()
    state.value = "starting"
    status.value = "Запрашиваем доступ к микрофону…"
    try {
      current.addEventListener("ended", () => {
        if (recorder === current) void finish()
      })
      await current.start()
      if (operation !== version) {
        current.cancel()
        return
      }
      state.value = "recording"
      status.value = "Идёт запись. Нажмите «Завершить запись», когда разговор закончится."
    } catch (cause) {
      if (operation !== version) return
      recorder = undefined
      state.value = "idle"
      status.value = message(cause)
    }
  }

  async function finish() {
    if (!recorder || state.value !== "recording") return
    const current = recorder
    const operation = version
    state.value = "busy"
    status.value = "Завершаем запись…"
    try {
      const result = await current.stop()
      if (operation !== version) return
      if (!result.file || result.duration <= 0) {
        status.value = "Запись пустая. Попробуйте ещё раз."
        return
      }
      audio.value = result.file
      status.value = "Запись готова."
    } catch (cause) {
      if (operation === version) status.value = message(cause)
    } finally {
      if (operation === version) {
        recorder = undefined
        state.value = "idle"
      }
    }
  }

  async function pickFile() {
    if (state.value !== "idle") return
    const operation = ++version
    stopPlayback()
    state.value = "busy"
    status.value = ""
    try {
      const picked = await openFilePicker({ accept: "audio/*,.wav,.mp3,.m4a,.ogg,.webm,.flac,.aac" })
      if (operation !== version || !picked) return
      if (picked.size <= 0) {
        status.value = "Аудиофайл пуст."
        return
      }
      audio.value = picked
      status.value = "Аудиофайл выбран."
    } catch {
      if (operation === version) status.value = "Не удалось открыть аудиофайл."
    } finally {
      if (operation === version) state.value = "idle"
    }
  }

  async function analyzeAudio() {
    const file = audio.value
    if (!file || !transcribe || state.value !== "idle") return
    const operation = ++version
    stopPlayback()
    state.value = "busy"
    status.value = "Распознаём запись…"
    try {
      const turns = await transcribe(file)
      if (operation !== version) return
      if (!turns.some(turn => turn.text.trim())) {
        status.value = "Речь в этой записи не распознана."
        return
      }
      fill(turns)
      status.value = "Проверьте расшифровку перед разбором."
    } catch (cause) {
      if (operation === version) status.value = message(cause)
    } finally {
      if (operation === version) state.value = "idle"
    }
  }

  function play(file: File) {
    if (playing.value) {
      stopPlayback()
      return
    }
    try {
      const next = new AudioPlayer(file)
      next.addEventListener("completed", () => {
        if (player === next) stopPlayback()
      })
      player = next
      next.play()
      playing.value = true
    } catch {
      stopPlayback()
      status.value = "Не удалось воспроизвести этот файл."
    }
  }

  async function dictate(input?: UITextArea) {
    if (!dictation || state.value !== "idle") return
    const current = new SpeechRecognizer()
    const operation = ++version
    const prefix = input?.value.trim()
    const recognized: Turn[] = []
    let heard = false
    speech = current
    input?.blur()
    stopPlayback()
    state.value = "starting"
    status.value = "Запрашиваем доступ для диктовки…"
    current.addEventListener("result", result => {
      if (operation !== version || !result.isFinal || !result.transcript.trim()) return
      heard = true
      const text = result.transcript.trim()
      if (input) input.value = [prefix, text].filter(Boolean).join(" ")
      else recognized.push({ id: "spoken-" + recognized.length, text })
      status.value = input ? "Реплику можно отредактировать."
        : "Распознано фрагментов: " + recognized.length
    })
    current.addEventListener("error", code => {
      if (operation === version) status.value = message(code)
    })
    current.addEventListener("end", () => {
      if (operation !== version) return
      speech = undefined
      state.value = "idle"
      if (recognized.length) {
        fill(recognized)
        status.value = "Проверьте реплики и подпишите участников."
      } else if (!heard && (status.value === "Слушаем реплику…" || status.value === "Слушаем разговор…")) {
        status.value = message("noSpeech")
      }
    })
    try {
      await current.start({
        language: "ru-RU", onDevice: true, interimResults: false, continuous: input === undefined,
      })
      if (operation !== version) current.abort()
      else if (speech === current) {
        state.value = "dictating"
        status.value = input ? "Слушаем реплику…" : "Слушаем разговор…"
      }
    } catch (cause) {
      if (operation !== version) return
      speech = undefined
      state.value = "idle"
      status.value = message(cause)
    }
  }

  const node = UIColumn(
    sectionTitle("Диктофон и файлы"),
    UIColumn(() => {
      const file = audio.value
      switch (state.value) {
        case "recording": return [
          demoRow("Завершить запись", () => { void finish() }).named("finish-recording"),
          demoRow("Отменить запись", cancel),
        ]
        case "dictating": return [
          demoRow("Завершить диктовку", () => {
            state.value = "finishing"
            speech?.stop()
          }),
          demoRow("Отменить диктовку", cancel),
        ]
        case "starting":
        case "busy":
        case "finishing": return [demoRow("Отмена", cancel)]
        case "idle": return [
          canRecord ? demoRow("Записать разговор", () => { void start() }).named("start-recording") : null,
          dictation ? demoRow("Распознать разговор вживую", () => { void dictate() }) : null,
          demoRow("Импортировать аудиофайл", () => { void pickFile() }).named("import-audio"),
          file ? caption(file.name) : null,
          file ? demoRow(playing.value ? "Остановить" : "Прослушать", () => play(file)) : null,
          file && transcribe ? demoRow("Расшифровать запись", () => { void analyzeAudio() }) : null,
          file && !transcribe ? caption("Расшифровка файлов пока недоступна. Можно прослушать и внести реплики вручную.") : null,
          file ? demoRow("Оставить только текст", close).named("discard-draft-audio") : null,
        ]
      }
    }),
    UIColumn(() => status.value ? [caption(status.value)] : []),
  ).style({ gap: 5 })

  return {
    node, close, suspend: cancel, active: () => state.value !== "idle",
    dictationControls: dictation ? UIColumn(() => [
      state.value === "dictating" ? demoRow("Завершить диктовку", () => {
        state.value = "finishing"
        speech?.stop()
      }) : null,
      state.value !== "idle" ? demoRow("Отменить диктовку", cancel) : null,
      status.value ? caption(status.value) : null,
    ]) : null,
    dictate: (input: UITextArea) => dictation
      ? demoRow("Продиктовать реплику", () => { void dictate(input) }) : null,
  }
}
