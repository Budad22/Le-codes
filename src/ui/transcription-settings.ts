import {
  readTranscriptionConnection, checkTranscriptionConnection, saveTranscriptionConnection, transcriptionConnection,
} from "../meeting/transcription"
import type { TranscriptionConnection } from "../meeting/transcription"
import { action, caption, heading, ink, page, sectionTitle } from "./notebook"
import { smallButton } from "./dialogue"
import { writingStatus } from "./writing-status"

export const asrConnection = signal<TranscriptionConnection | null>(null)
export const asrConnectionReady = readTranscriptionConnection().then(saved => { asrConnection.value = saved })

export async function openAsrSettings() {
  await asrConnectionReady
  openTranscriptionSettings(asrConnection.value ?? await readTranscriptionConnection(true), value => { asrConnection.value = value })
}

export function openTranscriptionSettings(
  current: TranscriptionConnection | null, update: (value: TranscriptionConnection | null) => void,
) {
  openServerSettings({
    title: "Сервер расшифровки",
    detail: "По умолчанию запись расшифровывается на устройстве. Подключите сервер, чтобы отправлять ему выбранные записи.",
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
  about?: string
  current: TranscriptionConnection | null
  parse: (origin: string, token: string) => TranscriptionConnection
  check: (connection: TranscriptionConnection) => Promise<void>
  persist: (connection: TranscriptionConnection | null) => Promise<void>
  update?: (connection: TranscriptionConnection | null) => void
}

export function openServerSettings(options: Settings) {
  const { current, prefix, about } = options
  const error = signal("")
  const saving = signal("")
  const showAbout = signal(false)
  let closed = false
  const style = { height: 48, px: 12, fontSize: 16, bgColor: ink.surface, borderRadius: 12,
    border: "1px solid " + ink.fieldBorder } as const
  const origin = UIInput().style({ ...style, type: "url", placeholder: "https://сервер" }).named(prefix + "-origin")
  const token = UIInput().style({ ...style, type: "password", placeholder: "Ключ сервера" }).named(prefix + "-token")
  origin.value = current?.origin ?? ""
  function back() {
    closed = true
    Router.pop()
  }
  async function save(disconnect = false) {
    if (saving.value) return
    saving.value = disconnect ? "Отключаем сервер…" : "Проверяем подключение…"
    error.value = ""
    try {
      const address = origin.value.trim().replace(/\/+$/u, "")
      const key = token.value.trim() || (current?.origin === address ? current.token : "")
      const connection = disconnect ? null : options.parse(address, key)
      if (connection) await options.check(connection)
      if (closed) return
      await options.persist(connection)
      options.update?.(connection)
      if (!closed) back()
    } catch (cause) {
      if (!closed) error.value = cause instanceof Error ? cause.message : "Не удалось подключиться."
    } finally { saving.value = "" }
  }
  Router.push(page([
    heading(options.title),
    UIColumn(
      caption(options.detail),
      about ? UIButton(UIText(() => showAbout.value ? "Скрыть описание" : "Что это такое?")
        .style({ color: ink.accent, fontSize: 14, textDecoration: "underline" }))
        .style({ alignSelf: "flex-start", minHeight: 44, $pressed: { opacity: 0.7 } })
        .onClick(() => { showAbout.value = !showAbout.value }).named(prefix + "-about") : null,
      about ? UIColumn(() => showAbout.value ? [
        caption(about).style({ p: 12, bgColor: ink.lavender, borderRadius: 10 }),
      ] : []) : null,
    ).style({ gap: 2 }),
    UIColumn(sectionTitle("Адрес"), origin).style({ gap: 6 }),
    UIColumn(sectionTitle("Ключ"), token).style({ gap: 6 }),
    UIColumn(() => error.value ? [caption(error.value).style({ color: ink.danger })] : []),
    writingStatus(() => saving.value),
    action(current ? "Проверить и сохранить" : "Подключить", () => { void save() })
      .style({ display: () => saving.value ? "none" : "flex" }).named("connect-" + prefix),
    current ? smallButton("Отключить", () => { void save(true) })
      .style({ display: () => saving.value ? "none" : "flex" }).named("disconnect-" + prefix) : null,
  ], back))
}
