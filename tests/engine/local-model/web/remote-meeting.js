import { attachEvidence, maxTranscriptBytes, transcriptForServer } from "../../../../engine/remote/meeting-protocol.mjs"

export async function loadRemoteMeeting() {
  const response = await fetch("./remote-config.json", { cache: "no-store" })
  if (!response.ok) throw Error("Сервер анализа не настроен в этой сборке")
  const { origin, pinned = false } = await response.json()
  const endpoint = new URL("/v1/meeting/disagreements", origin)
  if (endpoint.protocol !== "https:" || endpoint.origin !== origin) throw Error("Нужен HTTPS сервера анализа")
  return pinned ? new URL(endpoint.pathname, location.href) : endpoint
}

export async function analyzeRemotely(endpoint, key, turns, revision, signal) {
  const body = JSON.stringify({ turns: transcriptForServer(turns) })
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
  if (!response.ok) throw Error(report?.error ?? "Ошибка сервера анализа (" + response.status + ")")
  return attachEvidence(report, turns, revision)
}
