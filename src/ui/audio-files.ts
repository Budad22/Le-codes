import { attachAudioFile, audioFileSource, detachAudioFile, listAudioFiles } from "../meeting/audio-attachments"
import type { AttachedAudio } from "../meeting/audio-attachments"
import { smallButton } from "./dialogue"
import { action, caption, ink, sectionTitle } from "./notebook"
import { writingStatus } from "./writing-status"

type ExampleAudio = { name: string; key: string; asset: string }
type AudioItem = AttachedAudio | ExampleAudio

export type ExampleAttachment = {
  read: () => ExampleAudio | undefined
  detach: () => boolean
}

type AudioFileEdits = {
  ensureMeeting: () => boolean
  removeLegacy: () => boolean
  detachExample: () => boolean
}

export function audioFiles(meetingId: string, legacyName: () => string | undefined,
  readExample: ExampleAttachment["read"], edits?: AudioFileEdits) {
  const attachments = signal<AttachedAudio[]>([])
  const items = computed<AudioItem[]>(() => {
    const recording = readExample()
    return recording ? [recording, ...attachments.value] : attachments.value
  })
  const operation = signal("")
  const reading = signal(false)
  const loaded = signal(false)
  const error = signal("")
  const playing = signal("")
  let player: AudioPlayer | undefined
  let readVersion = 0

  async function refresh() {
    const version = ++readVersion
    reading.value = true
    try {
      const items = await listAudioFiles(meetingId)
      if (readVersion === version) {
        attachments.value = items
        loaded.value = true
      }
    } catch {
      if (readVersion === version) error.value = "Не удалось открыть список файлов."
    } finally {
      if (readVersion === version) reading.value = false
    }
  }

  async function attach(picked: readonly File[]) {
    if (!edits || !picked.length) return false
    error.value = ""
    const usable = picked.filter(file => file.size > 0)
    if (usable.length !== picked.length) error.value = "Пустые файлы пропущены."
    const added: AttachedAudio[] = []
    for (const file of usable) {
      try {
        added.push(await attachAudioFile(meetingId, file))
      } catch { error.value = "Не удалось прикрепить «" + file.name + "»." }
    }
    if (!added.length) return false
    if (!edits.ensureMeeting()) {
      await Promise.allSettled(added.map(attachment => detachAudioFile(meetingId, attachment)))
      error.value = "Не удалось сохранить заседание с аудиофайлами."
      return false
    }
    await refresh()
    return true
  }

  async function pick() {
    if (!edits || operation.value) return
    operation.value = "Открываем выбор файлов…"
    error.value = ""
    try {
      const picked = await openFilePicker({ multiple: true })
      if (!picked.length) return
      operation.value = "Прикрепляем файлы…"
      await attach(picked)
    } catch { error.value = "Не удалось прикрепить файлы." }
    finally { operation.value = "" }
  }

  function stop() {
    const current = player
    player = undefined
    playing.value = ""
    current?.stop()
  }

  function play(attachment: AudioItem) {
    const same = playing.value === attachment.key
    stop()
    if (same) return
    try {
      const source = "asset" in attachment ? attachment.asset : audioFileSource(meetingId, attachment)
      const current = new AudioPlayer(source)
      current.addEventListener("completed", () => { if (player === current) stop() })
      player = current
      current.play()
      playing.value = attachment.key
    } catch {
      stop()
      error.value = "Не удалось воспроизвести файл."
    }
  }

  async function detach(attachment: AudioItem) {
    if (!edits || operation.value) return
    operation.value = "Открепляем файл…"
    error.value = ""
    if (playing.value === attachment.key) stop()
    try {
      if ("asset" in attachment) {
        if (!edits.detachExample()) error.value = "Не удалось открепить файл."
      } else {
        await detachAudioFile(meetingId, attachment)
        await refresh()
      }
    } catch { error.value = "Не удалось открепить файл." }
    finally { operation.value = "" }
  }

  const createView = (visible = () => true) => UIColumn(
    edits ? action("Прикрепить файлы", () => { void pick() }).named("attach-audio-files") : null,
    edits ? caption(files.supported ? "Файлы хранятся на устройстве."
      : "Файлы с устройства доступны до закрытия приложения.") : null,
    UIColumn(() => items.value.map((item, index) => UIColumn(
      sectionTitle(item.name),
      "file" in item && item.file && files.supported ? caption("Доступно до закрытия приложения.") : null,
      UIRow(
        smallButton(() => playing.value === item.key ? "Остановить" : "Слушать", () => play(item))
          .named("play-attached-" + index),
        edits ? smallButton("Открепить", () => { void detach(item) }).named("detach-audio-" + index) : null,
      ).style({ gap: 6 }),
    ).style({ p: 10, gap: 4, borderRadius: 10, bgColor: ink.surface }))).style({ gap: 6 }),
    UIColumn(() => {
      const old = legacyName()
      if (old) return [
        caption("Копия файла «" + old + "» недоступна."),
        edits ? smallButton("Убрать", () => {
          if (!edits.removeLegacy()) error.value = "Не удалось открепить файл."
        }).style({ alignSelf: "flex-start" }).named("forget-legacy-audio") : null,
      ]
      if (edits || items.value.length || error.value) return []
      return loaded.value && !reading.value ? [caption("Аудиофайлов пока нет.")] : []
    }),
    writingStatus(() => visible() ? operation.value || (reading.value ? "Загружаем аудиофайлы…" : "") : ""),
    UIColumn(() => error.value ? [caption(error.value)] : []),
  ).style({ gap: 9, p: 14, borderRadius: 13, border: "1px solid " + ink.border, bgColor: ink.lavender })

  return { attach, createView, refresh, stop, busy: () => Boolean(operation.value) }
}
