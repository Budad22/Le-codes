import { attachAudioFile, audioAccept, audioFileSource, detachAudioFile, listAudioFiles } from "../meeting/audio-attachments"
import type { AttachedAudio } from "../meeting/audio-attachments"
import { smallButton } from "./dialogue"
import { action, caption, ink, sectionTitle } from "./notebook"

type ExampleAudio = { name: string; key: string; asset: string }
type AudioItem = AttachedAudio | ExampleAudio

export type ExampleAttachment = {
  read: () => ExampleAudio | undefined
  detach: () => boolean
}

export function audioFiles(meetingId: string, ensureMeeting: () => boolean,
  legacyName: () => string | undefined, removeLegacy: () => boolean, example: ExampleAttachment) {
  const attachments = signal<AttachedAudio[]>([])
  const items = computed<AudioItem[]>(() => {
    const recording = example.read()
    return recording ? [recording, ...attachments.value] : attachments.value
  })
  const busy = signal(false)
  const error = signal("")
  const playing = signal("")
  let player: AudioPlayer | undefined
  let readVersion = 0

  async function refresh() {
    const version = ++readVersion
    try {
      const items = await listAudioFiles(meetingId)
      if (readVersion === version) attachments.value = items
    } catch {
      if (readVersion === version) error.value = "Не удалось открыть список файлов."
    }
  }

  async function pick() {
    if (busy.value) return
    busy.value = true
    error.value = ""
    try {
      const picked = await openFilePicker({ accept: audioAccept, multiple: true })
      if (!picked.length) return
      const usable = picked.filter(file => file.size > 0)
      if (usable.length !== picked.length) error.value = "Пустые файлы пропущены."
      if (!usable.length) return
      const added: AttachedAudio[] = []
      for (const file of usable) {
        try {
          added.push(await attachAudioFile(meetingId, file))
        } catch { error.value = "Не удалось прикрепить «" + file.name + "»." }
      }
      if (!added.length) return
      if (!ensureMeeting()) {
        await Promise.allSettled(added.map(attachment => detachAudioFile(meetingId, attachment)))
        throw new Error("save_failed")
      }
      await refresh()
    } catch { error.value = "Не удалось прикрепить файлы." }
    finally { busy.value = false }
  }

  function stop() {
    player?.stop()
    player = undefined
    playing.value = ""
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
    if (busy.value) return
    busy.value = true
    error.value = ""
    if (playing.value === attachment.key) stop()
    try {
      if ("asset" in attachment) {
        if (!example.detach()) error.value = "Не удалось открепить файл."
      } else {
        await detachAudioFile(meetingId, attachment)
        await refresh()
      }
    } catch { error.value = "Не удалось открепить файл." }
    finally { busy.value = false }
  }

  const createView = () => UIColumn(
    action("Прикрепить файлы", () => { void pick() }).named("attach-audio-files"),
    caption(files.supported ? "Файлы хранятся на устройстве." : "Файлы с устройства доступны до закрытия приложения."),
    UIColumn(() => items.value.map((item, index) => UIColumn(
      sectionTitle(item.name),
      UIRow(
        smallButton(() => playing.value === item.key ? "Остановить" : "Слушать", () => play(item))
          .named("play-attached-" + index),
        smallButton("Открепить", () => { void detach(item) }).named("detach-audio-" + index),
      ).style({ gap: 6 }),
    ).style({ p: 10, gap: 4, borderRadius: 10, bgColor: ink.surface }))).style({ gap: 6 }),
    UIColumn(() => {
      const old = legacyName()
      return old ? [
        caption("Копия файла «" + old + "» недоступна."),
        smallButton("Убрать", () => {
          if (!removeLegacy()) error.value = "Не удалось открепить файл."
        }).style({ alignSelf: "flex-start" }).named("forget-legacy-audio"),
      ] : []
    }),
    UIColumn(() => error.value ? [caption(error.value)] : []),
  ).style({ gap: 9, p: 14, borderRadius: 13, border: "1px solid " + ink.border, bgColor: ink.lavender })

  return { createView, refresh, stop, busy: () => busy.value }
}
