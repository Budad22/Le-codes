import {
  checkDisagreementConnection, disagreementConnection, readDisagreementConnection, saveDisagreementConnection,
} from "../meeting/disagreements"
import type { DisagreementConnection } from "../meeting/disagreements"
import { action, caption, heading, ink, page, sectionTitle } from "./notebook"
import { smallButton } from "./dialogue"

export const analysisConnection = signal<DisagreementConnection | null>(null)
const initialConnection = readDisagreementConnection()
void initialConnection.then(value => { analysisConnection.value = value })
export const whenAnalysisConnectionLoaded = () => initialConnection.then(() => analysisConnection.value)

export function openDisagreementSettings(onConnected?: () => void) {
  const current = analysisConnection.value
  const error = signal("")
  const saving = signal(false)
  let closed = false
  const style = { height: 48, px: 12, fontSize: 16, bgColor: ink.surface, borderRadius: 12,
    border: "1px solid " + ink.fieldBorder } as const
  const origin = UIInput().style({ ...style, type: "url", placeholder: "https://сервер" }).named("analysis-origin")
  const token = UIInput().style({ ...style, type: "password", placeholder: "Ключ сервера" }).named("analysis-token")
  origin.value = current?.origin ?? "https://100.91.51.27:8444"
  function back() {
    closed = true
    Router.pop()
  }
  async function save(disconnect = false) {
    if (saving.value) return
    saving.value = true
    error.value = ""
    try {
      const base = origin.value.trim().replace(/\/+$/, "")
      const savedKey = current?.origin === base ? current.token : ""
      const connection = disconnect ? null : disagreementConnection(base, token.value || savedKey)
      if (connection) await checkDisagreementConnection(connection)
      if (closed) return
      await saveDisagreementConnection(connection)
      analysisConnection.value = connection
      if (!closed) {
        back()
        if (connection) onConnected?.()
      }
    } catch (cause) {
      if (!closed) error.value = cause instanceof Error ? cause.message : "Не удалось подключиться."
    } finally { saving.value = false }
  }
  Router.push(page([
    heading("Сервер разбора"),
    caption("После расшифровки сервер разбора получит текст реплик. Найденные вопросы откроются в приложении. Ответы сохраняются на устройстве."),
    UIColumn(sectionTitle("Адрес"), origin).style({ gap: 6 }),
    UIColumn(sectionTitle("Ключ"), token).style({ gap: 6 }),
    action("Подключить", () => { void save() }).named("connect-analysis"),
    current ? smallButton("Отключить", () => { void save(true) }).named("disconnect-analysis") : null,
    UIColumn(() => saving.value ? [caption("Подключаем…")] : error.value ? [caption(error.value)] : []),
  ], back))
}
