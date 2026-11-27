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
  const transcribed = signal(false)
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
    transcribed.value = false
  }

  async function applyTranscript(file: File, operation: number) {
    if (!transcribe) return
    status.value = "Распознаём запись…"
    try {
      const turns = (await transcribe(file)).flatMap(turn =>
        typeof turn?.text === "string" && turn.text.trim() ? [{
          ...turn,
          speakerId: typeof turn.speakerId === "string" ? turn.speakerId.trim() : undefined,
        }] : [],
      )
      if (operation !== version) return
      if (!turns.length) {
        status.value = "Речь в этой записи не распознана."
        return
      }
      fill(turns)
      transcribed.value = true
      status.value = turns.every(turn => turn.speakerId?.trim())
        ? "Расшифровка добавлена. Проверьте участников."
        : "Расшифровка добавлена. Назначьте авторов фрагментам без имени."
    } catch {
      if (operation === version) status.value = "Не удалось расшифровать файл. Можно повторить попытку."
    }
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
      transcribed.value = false
      status.value = "Запись готова."
      await applyTranscript(result.file, operation)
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
      transcribed.value = false
      status.value = "Аудиофайл выбран."
      await applyTranscript(picked, operation)
    } catch {
      if (operation === version) status.value = "Не удалось открыть аудиофайл."
    } finally {
      if (operation === version) state.value = "idle"
    }
  }

  async function analyzeAudio() {
    const file = audio.value
    if (!file || !transcribe || transcribed.value || state.value !== "idle") return
    const operation = ++version
    stopPlayback()
    state.value = "busy"
    try {
      await applyTranscript(file, operation)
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
    const recognized: Turn[] = []
    let partial = ""
    speech = current
    input?.blur()
    stopPlayback()
    state.value = "starting"
    status.value = "Запрашиваем доступ для диктовки…"
    current.addEventListener("result", result => {
      if (operation !== version) return
      const text = result.transcript.trim()
      if (!text) return
      if (!result.isFinal) {
        partial = text
        return
      }
      partial = ""
      recognized.push({ id: "spoken-" + recognized.length, text })
      if (!input) status.value = "Распознано фрагментов: " + recognized.length
    })
    current.addEventListener("error", code => {
      if (operation === version) status.value = message(code)
    })
    current.addEventListener("end", () => {
      if (operation !== version) return
      speech = undefined
      state.value = "idle"
      if (partial && partial !== recognized[recognized.length - 1]?.text) {
        recognized.push({ id: "spoken-" + recognized.length, text: partial })
      }
      if (recognized.length && input) {
        input.value = [input.value.trim(), ...recognized.map(turn => turn.text)].filter(Boolean).join("\n")
        status.value = "Реплика добавлена выбранному участнику. Проверьте текст."
      } else if (recognized.length) {
        fill(recognized)
        status.value = "Назначьте участников в разделе «Фрагменты без автора»."
      } else if (status.value === "Слушаем реплику…" || status.value === "Слушаем разговор…"
        || status.value === "Завершаем диктовку…") {
        status.value = message("noSpeech")
      }
    })
    try {
      await current.start({
        language: "ru-RU", onDevice: true, interimResults: true, continuous: input === undefined,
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

  function finishDictation() {
    state.value = "finishing"
    status.value = "Завершаем диктовку…"
    speech?.stop()
  }

  const createView = () => UIColumn(
    sectionTitle("Диктофон и файлы"),
    UIColumn(() => {
      const file = audio.value
      switch (state.value) {
        case "recording": return [
          demoRow("Завершить запись", () => { void finish() }).named("finish-recording"),
          demoRow("Отменить запись", cancel),
        ]
        case "dictating": return [
          demoRow("Завершить диктовку", finishDictation),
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
          file && transcribe && !transcribed.value
            ? demoRow("Повторить расшифровку", () => { void analyzeAudio() }) : null,
          file && transcribed.value ? caption("Текст добавлен к репликам.") : null,
          file && !transcribe ? caption("Расшифровка файлов пока недоступна. Можно прослушать и внести реплики вручную.") : null,
          file ? demoRow("Оставить только текст", close).named("discard-draft-audio") : null,
        ]
      }
    }),
    UIColumn(() => status.value ? [caption(status.value)] : []),
  ).style({ gap: 5 })

  return {
    createView, close, suspend: cancel, active: () => state.value !== "idle",
    dictationControls: dictation ? UIColumn(() => [
      state.value === "dictating" ? demoRow("Завершить диктовку", finishDictation) : null,
      state.value !== "idle" ? demoRow("Отменить диктовку", cancel) : null,
      status.value ? caption(status.value) : null,
    ]) : null,
    dictate: (input: UITextArea) => dictation
      ? demoRow("Продиктовать реплику", () => { void dictate(input) }) : null,
  }
}
