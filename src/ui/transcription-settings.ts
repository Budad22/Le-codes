import {
  checkTranscriptionConnection, saveTranscriptionConnection, transcriptionConnection,
} from "../meeting/transcription"
import type { TranscriptionConnection } from "../meeting/transcription"
import { action, caption, heading, ink, page, sectionTitle } from "./notebook"
import { smallButton } from "./dialogue"

export function openTranscriptionSettings(
  current: TranscriptionConnection | null, update: (value: TranscriptionConnection | null) => void,
) {
  const error = signal("")
  const saving = signal(false)
  let closed = false
  const style = { height: 48, px: 12, fontSize: 16, bgColor: ink.surface, borderRadius: 12,
    border: "1px solid " + ink.fieldBorder } as const
  const origin = UIInput().style({ ...style, type: "url", placeholder: "https://сервер" }).named("asr-origin")
  const token = UIInput().style({ ...style, type: "password", placeholder: "Ключ сервера" }).named("asr-token")
  origin.value = current?.origin ?? ""
  function back() {
    closed = true
    Router.pop()
  }
  async function save(disconnect = false) {
    if (saving.value) return
    saving.value = true
    error.value = ""
    try {
      const connection = disconnect ? null : transcriptionConnection(origin.value, token.value)
      if (connection) await checkTranscriptionConnection(connection)
      if (closed) return
      await saveTranscriptionConnection(connection)
      update(connection)
      if (!closed) back()
    } catch (cause) {
      if (!closed) error.value = cause instanceof Error ? cause.message : "Не удалось подключиться."
    } finally { saving.value = false }
  }
  Router.push(page([
    heading("Сервер расшифровки"),
    caption("Записи и файлы отправляются на этот сервер. Реплики сохраняются на устройстве."),
    UIColumn(sectionTitle("Адрес"), origin).style({ gap: 6 }),
    UIColumn(sectionTitle("Ключ"), token).style({ gap: 6 }),
    action("Подключить", () => { void save() }).named("connect-asr"),
    current ? smallButton("Отключить", () => { void save(true) }).named("disconnect-asr") : null,
    UIColumn(() => saving.value ? [caption("Подключаем…")] : error.value ? [caption(error.value)] : []),
  ], back))
}
