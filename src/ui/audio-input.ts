import type { TranscribeAudioFile, Turn } from "../contracts/meeting-engine"
import { action, caption, demoRow, ink, sectionTitle } from "./notebook"
import { localSpeech, localSpeechAvailable } from "../meeting/local-speech"
import { contestTranscribe } from "../meeting/contest-asr"
import { readTranscriptionConnection, serverTranscriber } from "../meeting/transcription"
import type { TranscriptionConnection } from "../meeting/transcription"
import { audioAccept, readTranscriptInput, setTranscriptInput } from "../meeting/audio-attachments"
import { dialogueFromAudio } from "../meeting/dialogue"
import type { Message } from "../meeting/dialogue"
import { openTranscriptionSettings } from "./transcription-settings"
import { audioFiles } from "./audio-files"
import type { ExampleAttachment } from "./audio-files"
import { smallButton } from "./dialogue"
import { writingStatus } from "./writing-status"

const devSpeechApproved = signal(false)
const preferServer = signal(false)
const connection = signal<TranscriptionConnection | null>(null)
void readTranscriptionConnection().then(value => { connection.value = value })

const transcriptionErrors: Record<string, string> = {
  audio_too_large: "Файл превышает лимит сервера расшифровки.",
  audio_too_long: "Запись длиннее 90 минут.",
  audio_too_large_contest: "Для записи больше 10 МБ выберите сжатую копию в OGG или MP3.",
  transcription_timeout: "Сервер не успел расшифровать запись. Попробуйте ещё раз.",
  download_failed: "Не удалось получить аудио с LeCodes. Нажмите «Расшифровать», чтобы повторить.",
  contest_unavailable: "Расшифровка команды пока недоступна. Можно повторить позже.",
  audio_too_large_dev: "Для теста выберите файл до 10 МБ.",
  model_missing: "На компьютере ещё не подготовлены файлы модели.",
  engine_unavailable: "Не удалось открыть движок. Проверьте подключение к LeCodes Dev.",
  invalid_audio: "Не удалось прочесть звук в этом файле.",
  server_busy: "Сервер уже расшифровывает запись. Повторите чуть позже.",
  unauthorized: "Сервер не принял ключ. Проверьте подключение.",
  server_unavailable: "Сервер недоступен. Повторите позже.",
}

function message(cause: unknown) {
  const code = cause instanceof Error ? cause.message : cause
  if (code === "denied") return "Разрешите доступ к микрофону в настройках телефона."
  if (code === "noSpeech") return "Речь не распознана. Попробуйте ещё раз."
  if (code === "unavailable") return "Русская офлайн-диктовка недоступна на этом телефоне."
  return "Не удалось обработать звук. Попробуйте ещё раз."
}

export function audioInput(
  meetingId: string,
  ensureMeeting: () => boolean,
  legacyName: () => string | undefined,
  removeLegacy: () => boolean,
  example: ExampleAttachment,
  onDictated: (turns: readonly Turn[]) => void,
  openDraft: () => void,
  localTranscribe?: TranscribeAudioFile,
) {
  const mobile = device.platform === "android" || device.platform === "ios"
  const canRecord = AudioRecorder.supported
  const dictation = mobile && SpeechRecognizer.supported
  const state = signal<"idle" | "starting" | "recording" | "busy" | "attaching" | "dictating" | "finishing">("idle")
  const status = signal("")
  const tab = signal<"transcript" | "files">("transcript")
  const attachments = audioFiles(meetingId, legacyName, example.read, {
    ensureMeeting, removeLegacy, detachExample: example.detach,
  })
  const existing = readTranscriptInput(meetingId)
  const audio = signal<File | null>(existing?.file ?? null)
  const draft = signal<Message[]>(existing?.draft ?? [])
  const playing = signal(false)
  let player: AudioPlayer | undefined
  let recorder: AudioRecorder | undefined
  let speech: SpeechRecognizer | undefined
  let version = 0
  let resumePending = false
  const engine = localSpeech(text => { status.value = text })
  const devSpeech = () => localSpeechAvailable && devSpeechApproved.value
  const useServer = () => Boolean(connection.value && (!devSpeech() || preferServer.value))

  function stopPlayback() {
    player?.stop()
    player = undefined
    playing.value = false
  }

  function cancel() {
    version++
    engine.cancel()
    const activeSpeech = speech
    speech = undefined
    activeSpeech?.abort()
    const activeRecorder = recorder
    recorder = undefined
    activeRecorder?.cancel()
    state.value = "idle"
    status.value = ""
    stopPlayback()
    attachments.stop()
  }

  function selectInput(file: File) {
    resumePending = false
    audio.value = file
    draft.value = []
    setTranscriptInput(meetingId, { file })
  }

  function chooseTab(next: "transcript" | "files") {
    if (state.value !== "idle" || attachments.busy() || tab.value === next) return
    stopPlayback()
    attachments.stop()
    tab.value = next
    if (next === "files") void attachments.refresh()
  }

  function settings() {
    openTranscriptionSettings(connection.value, value => {
      connection.value = value
      preferServer.value = !!value
      resumePending = !!value && !!audio.value && !draft.value.length
    })
  }

  function updateDraft(next: Message[]) {
    const file = audio.value
    if (!file) return
    draft.value = next
    setTranscriptInput(meetingId, { file, draft: next })
  }

  function applyDraft(save: (messages: readonly Message[]) => boolean) {
    if (!audio.value || !draft.value.length || !save(draft.value)) return false
    resumePending = false
    draft.value = []
    audio.value = null
    status.value = ""
    setTranscriptInput(meetingId)
    return true
  }

  async function prepareTranscript(file: File, operation: number) {
    const server = connection.value
    const transcribe = localTranscribe ?? (server && useServer() ? serverTranscriber(server)
      : devSpeech() ? engine.transcribe : contestTranscribe)
    if (!transcribe) {
      status.value = "Подключите расшифровку в меню «Ещё»."
      return
    }
    status.value = "Распознаём запись…"
    try {
      const turns = (await transcribe(file, () => operation === version)).flatMap(turn =>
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
      updateDraft(dialogueFromAudio(turns).map((message, index) => ({ ...message, id: "draft-" + index })))
      state.value = "attaching"
      status.value = "Прикрепляем аудио…"
      const attached = await attachments.attach([file])
      if (operation !== version) return
      status.value = ""
      if (!attached) toast("Расшифровка готова. Не удалось прикрепить аудио.")
      setTimeout(() => { if (operation === version) openDraft() }, 0)
    } catch (cause) {
      if (operation === version) {
        const code = cause instanceof Error ? cause.message : ""
        status.value = transcriptionErrors[code] ?? "Не удалось расшифровать. Можно повторить."
      }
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
    let ended = false
    try {
      current.addEventListener("ended", () => {
        if (recorder !== current) return
        ended = true
        void finish()
      })
      await current.start({
        raw: true, bitrate: useServer() ? 96 : 48,
        maxDuration: (useServer() ? 60 : 24) * 60 * 1000,
      })
      if (operation !== version) {
        current.cancel()
        return
      }
      state.value = "recording"
      // The host can interrupt the microphone before its start promise resolves.
      if (ended) await finish()
      else status.value = "Идёт запись."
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
      selectInput(result.file)
      status.value = "Запись готова."
      await prepareTranscript(result.file, operation)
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
    status.value = "Открываем выбор файла…"
    try {
      const picked = await openFilePicker({ accept: audioAccept })
      if (operation !== version) return
      if (!picked) {
        status.value = ""
        return
      }
      if (picked.size <= 0) {
        status.value = "Аудиофайл пуст."
        return
      }
      selectInput(picked)
      status.value = "Аудиофайл выбран."
      await prepareTranscript(picked, operation)
    } catch {
      if (operation === version) status.value = "Не удалось открыть аудиофайл."
    } finally {
      if (operation === version) state.value = "idle"
    }
  }

  async function analyzeAudio() {
    const file = audio.value
    if (!file || draft.value.length || state.value !== "idle") return
    const operation = ++version
    stopPlayback()
    state.value = "busy"
    try {
      await prepareTranscript(file, operation)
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

  async function dictate() {
    if (!dictation || state.value !== "idle") return
    const current = new SpeechRecognizer()
    const operation = ++version
    const recognized: Turn[] = []
    let partial = ""
    speech = current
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
      const turn = { id: "spoken-" + recognized.length, text }
      recognized.push(turn)
      onDictated([turn])
      status.value = "Слушаем…"
    })
    current.addEventListener("error", code => {
      if (operation === version) status.value = message(code)
    })
    current.addEventListener("end", () => {
      if (operation !== version) return
      speech = undefined
      state.value = "idle"
      const last = partial && partial !== recognized[recognized.length - 1]?.text
        ? { id: "spoken-" + recognized.length, text: partial } : undefined
      if (last) recognized.push(last)
      if (recognized.length) {
        if (last) onDictated([last])
        status.value = ""
      } else if (status.value === "Слушаем…" || status.value === "Завершаем…") {
        status.value = message("noSpeech")
      }
    })
    try {
      await current.start({
        language: "ru-RU", onDevice: true, interimResults: true, continuous: true,
      })
      if (operation !== version) current.abort()
      else if (speech === current) {
        state.value = "dictating"
        status.value = "Слушаем…"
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
    status.value = "Завершаем…"
    speech?.stop()
  }

  function progressLabel() {
    if (state.value === "idle" || (state.value === "dictating" && status.value !== "Слушаем…")) return ""
    return status.value
  }

  const transcriptView = () => UIColumn(
    sectionTitle("Диктофон"),
    engine.mount(),
    UIColumn(() => {
      if (localTranscribe || state.value !== "idle") return []
      return [
        localSpeechAvailable && !devSpeech() ? caption(
          "В режиме Dev запись временно проходит через компьютер. Распознавание выполняется на этом устройстве.",
        ) : null,
        localSpeechAvailable && (!devSpeech() || useServer()) ? demoRow("Распознавать на устройстве", () => {
          devSpeechApproved.value = true
          preferServer.value = false
          if (audio.value) void analyzeAudio()
        }).named("enable-local-speech") : null,
        useServer() ? caption("Запись отправляется на выбранный сервер.") : devSpeech() ? caption("Распознавание на устройстве.")
          : caption("Для расшифровки запись отправляется на сервер команды."),
      ]
    }),
    UIColumn(() => {
      const file = audio.value
      switch (state.value) {
        case "recording": return [
          demoRow("Стоп", () => { void finish() }).named("finish-recording"),
          demoRow("Отменить запись", cancel),
        ]
        case "dictating": return [
          demoRow("Завершить диктовку", finishDictation),
          demoRow("Отменить диктовку", cancel),
        ]
        case "starting":
        case "busy":
        case "finishing": return [demoRow("Отмена", cancel).named("cancel-audio-input")]
        case "attaching": return []
        case "idle": return [
          canRecord ? action("Записать", () => { void start() }).named("start-recording") : null,
          dictation ? demoRow("Диктовать", () => { void dictate() }).named("start-dictation") : null,
          demoRow(file ? "Заменить аудиофайл" : "Выбрать аудиофайл", () => { void pickFile() }).named("import-audio"),
          file ? caption(file.name) : null,
          file ? demoRow(playing.value ? "Остановить" : "Прослушать", () => play(file)) : null,
          draft.value.length ? action("Открыть черновик", openDraft).named("open-transcript-draft")
            : file
              ? demoRow("Расшифровать", () => { void analyzeAudio() }).named("retry-transcription") : null,
        ]
      }
    }),
    writingStatus(() => tab.value === "transcript" ? progressLabel() : ""),
    UIColumn(() => status.value && !progressLabel() ? [caption(status.value)] : []),
  ).style({ gap: 8, p: 14, borderRadius: 13, border: "1px solid " + ink.border, bgColor: ink.lavender })

  const createView = () => UIColumn(
    UIRow(
      smallButton("Расшифровки", () => chooseTab("transcript"), () => tab.value === "transcript")
        .style({ flexGrow: 1 }).named("audio-transcriptions-tab"),
      smallButton("Файлы", () => chooseTab("files"), () => tab.value === "files")
        .style({ flexGrow: 1 }).named("audio-files-tab"),
    ).style({ gap: 6 }),
    transcriptView().style({ display: () => tab.value === "transcript" ? "flex" : "none" }),
    attachments.createView(() => tab.value === "files").style({ display: () => tab.value === "files" ? "flex" : "none" }),
  ).style({ gap: 10 })

  return {
    createView, settings, usesServer: useServer,
    close: (saved: boolean) => { cancel(); if (!saved) setTranscriptInput(meetingId) },
    suspend: () => { cancel(); tab.value = "transcript" },
    draft: () => draft.value, updateDraft, applyDraft,
    resume: () => {
      if (!resumePending || !useServer()) return
      resumePending = false
      void analyzeAudio()
    },
    leave: () => {
      if (state.value !== "idle" || attachments.busy()) return false
      stopPlayback()
      attachments.stop()
      return true
    },
    canDictate: dictation,
    listening: () => state.value === "dictating",
    toggleLive: () => {
      if (state.value === "dictating") finishDictation()
      else if (state.value === "idle") void dictate()
    },
    liveStatus: () => status.value,
    progressLabel,
  }
}
