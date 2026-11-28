import { maxTranscriptBytes } from "../../../../engine/remote/meeting-protocol.mjs"
import { hearingInput, hearingItems } from "../../../../engine/hearing/analysis.mjs"

export async function loadRemoteMeeting() {
  const response = await fetch("./remote-config.json", { cache: "no-store" })
  if (!response.ok) throw Error("Сервер анализа не настроен в этой сборке")
  const { origin, pinned = false } = await response.json()
  const endpoint = new URL("/v1/hearing/analysis", origin)
  if (endpoint.protocol !== "https:" || endpoint.origin !== origin) throw Error("Нужен HTTPS сервера анализа")
  return pinned ? new URL(endpoint.pathname, location.href) : endpoint
}

export async function analyzeRemotely(endpoint, key, turns, task, signal) {
  const input = hearingInput({ turns, tasks: Array.isArray(task) ? task : [task] })
  const labels = new Map()
  for (const turn of input.turns) {
    if (!labels.has(turn.speakerId)) labels.set(turn.speakerId, `Говорящий ${labels.size + 1}`)
    turn.speakerId = labels.get(turn.speakerId)
  }
  const body = JSON.stringify(input)
  if (new TextEncoder().encode(body).length > maxTranscriptBytes) throw Error("Расшифровка слишком большая")
  let response
  try {
    response = await fetch(endpoint, {
      method: "POST", redirect: "error", credentials: "omit", cache: "no-store", signal,
      headers: { "Content-Type": "application/json", Authorization: "Bearer " + key }, body,
    })
  } catch (error) {
    if (signal.aborted) throw error
    throw Error("Сервер недоступен. Проверьте подключение к Tailscale")
  }
  const report = await response.json().catch(() => null)
  if (!response.ok) throw Object.assign(Error(report?.error ?? "Ошибка сервера анализа (" + response.status + ")"), { status: response.status })
  const names = new Map([...labels].map(([name, label]) => [label, name]))
  const result = {}
  for (const name of input.tasks) {
    const items = hearingItems(report, input.turns, name).items
    const field = name === "summary" ? "text" : "question"
    for (const item of items) item[field] = item[field].replace(/Говорящий \d+/gu, label => names.get(label) ?? label)
    result[name] = items
  }
  return result
}
