import type { TranscribeAudioFile, Turn } from "../contracts/meeting-engine"

export type TranscriptionConnection = { origin: string; token: string }

const storageKey = "meeting.protocol.transcription.v1"
const maxBytes = 160 * 1024 * 1024
const path = "/v1/transcriptions"

export function transcriptionConnection(origin: string, token: string): TranscriptionConnection {
  const base = origin.trim().replace(/\/+$/, "")
  const https = /^https:\/\/[a-z0-9.-]+(?::[0-9]{1,5})?$/i.test(base)
  const testHost = device.platform !== "android" && device.platform !== "ios"
    && /^http:\/\/(?:localhost|127\.0\.0\.1)(?::[0-9]{1,5})?$/.test(base)
  if (!https && !testHost) throw new Error("Укажите HTTPS-адрес сервера.")
  if (!/^[A-Za-z0-9_-]{32,128}$/.test(token.trim())) throw new Error("Проверьте ключ сервера.")
  return { origin: base, token: token.trim() }
}

export async function readTranscriptionConnection(includeInactive = false): Promise<TranscriptionConnection | null> {
  try {
    const saved = await secureStorage.get(storageKey)
    if (!saved) return null
    const { origin, token, enabled } = JSON.parse(saved)
    if (!includeInactive && enabled !== true) return null
    return transcriptionConnection(origin, token)
  } catch { return null }
}

export async function saveTranscriptionConnection(connection: TranscriptionConnection | null) {
  if (connection) await secureStorage.set(storageKey, JSON.stringify({ ...connection, enabled: true }))
  else await secureStorage.remove(storageKey)
}

function request(connection: TranscriptionConnection, route: string, body?: FormData) {
  return fetch(connection.origin + route, {
    method: body ? "POST" : "GET", body,
    headers: { Authorization: "Bearer " + connection.token },
    cache: "no-store", timeout: body ? 600_000 : 10_000,
  })
}

export async function checkTranscriptionConnection(connection: TranscriptionConnection) {
  const response = await request(connection, "/v1/health")
  if (response.status === 401) throw new Error("Сервер не принял ключ.")
  if (response.status !== 200 || response.json().ready !== true) throw new Error("Сервер недоступен.")
}

export function decodeTurns(value: unknown): Turn[] {
  if (!Array.isArray(value)) throw new Error("invalid_result")
  const ids = new Set<string>()
  let lastStart = 0
  return value.map(item => {
    if (!item || typeof item.id !== "string" || !item.id || ids.has(item.id)
      || typeof item.text !== "string" || !item.text.trim()
      || !Number.isSafeInteger(item.startMs) || !Number.isSafeInteger(item.endMs)
      || item.startMs < lastStart || item.endMs < item.startMs || item.endMs > 90 * 60_000
      || (item.speakerId !== undefined && (typeof item.speakerId !== "string" || !item.speakerId.trim())))
      throw new Error("invalid_result")
    lastStart = item.startMs
    ids.add(item.id)
    return { id: item.id, text: item.text, speakerId: item.speakerId,
      startMs: item.startMs, endMs: item.endMs }
  })
}

export function serverTranscriber(connection: TranscriptionConnection): TranscribeAudioFile {
  return async (file, active = () => true) => {
    if (file.size > maxBytes) throw new Error("audio_too_large")
    const form = new FormData()
    form.append("audio", file, "recording")
    const upload = await request(connection, path, form)
    if (!active()) return []
    if (upload.status === 413) throw new Error("audio_too_large")
    if (upload.status === 429) throw new Error("server_busy")
    if (upload.status === 401) throw new Error("unauthorized")
    if (upload.status !== 202) throw new Error("server_unavailable")
    const { id } = upload.json()
    if (typeof id !== "string" || !/^[a-f0-9]{32}$/.test(id)) throw new Error("invalid_result")
    return waitForTranscript(connection, id, active)
  }
}

async function waitForTranscript(connection: TranscriptionConnection, id: string, active: () => boolean) {
  const deadline = Date.now() + 45 * 60_000
  let reconnectUntil: number | undefined
  while (active() && Date.now() < deadline) {
    const result = await request(connection, path + "/" + id).catch(() => null)
    if (!active()) return []
    if (result && ![0, 502, 503, 504].includes(result.status)) {
      reconnectUntil = undefined
      if (result.status === 401) throw new Error("unauthorized")
      if (result.status !== 200) throw new Error("server_unavailable")
      const payload = result.json()
      if (payload.state === "done") return decodeTurns(payload.turns)
      if (payload.state === "failed") throw new Error(payload.error)
      if (payload.state !== "running") throw new Error("invalid_result")
    } else {
      // Recover the existing job after a short network outage, without uploading again.
      reconnectUntil ??= Date.now() + 45_000
      if (Date.now() >= reconnectUntil) break
    }
    await new Promise<void>(resolve => { setTimeout(resolve, 2000) })
  }
  if (!active()) return []
  throw new Error("server_unavailable")
}
