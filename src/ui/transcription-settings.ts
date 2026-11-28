import {
  checkTranscriptionConnection, saveTranscriptionConnection, transcriptionConnection,
} from "../meeting/transcription"
import type { TranscriptionConnection } from "../meeting/transcription"
import { action, caption, heading, ink, page, sectionTitle } from "./notebook"
import { smallButton } from "./dialogue"

export function openTranscriptionSettings(
  current: TranscriptionConnection | null, update: (value: TranscriptionConnection | null) => void,
) {
  openServerSettings({
    title: "Сервер расшифровки",
    detail: "Записи и файлы отправляются на этот сервер. Реплики сохраняются на устройстве.",
    prefix: "asr",
    current,
    parse: transcriptionConnection,
    check: checkTranscriptionConnection,
    persist: saveTranscriptionConnection,
    update,
  })
}

type Settings = {
  title: string
  detail: string
  prefix: string
  placeholder?: string
  current: TranscriptionConnection | null
  parse: (origin: string, token: string) => TranscriptionConnection
  check: (connection: TranscriptionConnection) => Promise<void>
  persist: (connection: TranscriptionConnection | null) => Promise<void>
  update?: (connection: TranscriptionConnection | null) => void
}

export function openServerSettings(options: Settings) {
  const { current, prefix } = options
  const error = signal("")
  const saving = signal(false)
  let closed = false
  const style = { height: 48, px: 12, fontSize: 16, bgColor: ink.surface, borderRadius: 12,
    border: "1px solid " + ink.fieldBorder } as const
  const origin = UIInput().style({ ...style, type: "url", placeholder: options.placeholder ?? "https://сервер" }).named(prefix + "-origin")
  const token = UIInput().style({ ...style, type: "password", placeholder: "Ключ сервера" }).named(prefix + "-token")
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
      const connection = disconnect ? null : options.parse(origin.value, token.value)
      if (connection) await options.check(connection)
      if (closed) return
      await options.persist(connection)
      options.update?.(connection)
      if (!closed) back()
    } catch (cause) {
      if (!closed) error.value = cause instanceof Error ? cause.message : "Не удалось подключиться."
    } finally { saving.value = false }
  }
  Router.push(page([
    heading(options.title),
    caption(options.detail),
    UIColumn(sectionTitle("Адрес"), origin).style({ gap: 6 }),
    UIColumn(sectionTitle("Ключ"), token).style({ gap: 6 }),
    action("Подключить", () => { void save() }).named("connect-" + prefix),
    current ? smallButton("Отключить", () => { void save(true) }).named("disconnect-" + prefix) : null,
    UIColumn(() => saving.value ? [caption("Подключаем…")] : error.value ? [caption(error.value)] : []),
  ], back))
}
