import type { Analysis, Turn } from "../contracts/meeting-engine"

export type DisagreementConnection = { origin: string; token: string }

const storageKey = "meeting.protocol.disagreements.v1"
const route = "/v1/hearing/analysis"

export function disagreementConnection(origin: string, token: string): DisagreementConnection {
  const base = origin.trim().replace(/\/+$/, "")
  const https = /^https:\/\/[a-z0-9.-]+(?::[0-9]{1,5})?$/i.test(base)
  const local = device.platform !== "android" && device.platform !== "ios"
    && /^http:\/\/(?:localhost|127\.0\.0\.1)(?::[0-9]{1,5})?$/.test(base)
  if (!https && !local) throw new Error("Укажите HTTPS-адрес сервера разбора без пути.")
  const key = token.trim()
  if (!/^[A-Za-z0-9_-]{32,128}$/.test(key)) throw new Error("Проверьте ключ сервера разбора.")
  return { origin: base, token: key }
}

export async function readDisagreementConnection(): Promise<DisagreementConnection | null> {
  try {
    const saved = await secureStorage.get(storageKey)
    if (!saved) return null
    const { origin, token } = JSON.parse(saved)
    return disagreementConnection(origin, token)
  } catch { return null }
}

export async function saveDisagreementConnection(connection: DisagreementConnection | null) {
  if (connection) await secureStorage.set(storageKey, JSON.stringify(connection))
  else await secureStorage.remove(storageKey)
}

async function request(connection: DisagreementConnection,
  turns: { id: number; speakerId: string; text: string }[], timeout: number,
) {
  const response = await fetch(connection.origin + route, {
    method: "POST", cache: "no-store", timeout,
    headers: { "Content-Type": "application/json", Authorization: "Bearer " + connection.token },
    body: JSON.stringify({ turns, tasks: ["disagreements"] }),
  }).catch(() => null)
  if (!response || response.status === 0) {
    throw new Error("Не удалось связаться с сервером разбора. Проверьте Tailscale и сертификат.")
  }
  if (response.status === 401) throw new Error("Сервер разбора не принял ключ.")
  if (response.status === 429) throw new Error("Сервер выполняет другой разбор. Повторите чуть позже.")
  if (response.status === 413) throw new Error("Расшифровка слишком большая для разбора.")
  if (response.status === 504) throw new Error("Разбор занял слишком много времени. Повторите запрос.")
  return response
}

export async function checkDisagreementConnection(connection: DisagreementConnection) {
  // An authenticated empty request confirms the API without sending a transcript or invoking a model.
  const response = await request(connection, [], 10_000)
  const body = response.status === 400 ? readBody(response) : undefined
  if (!record(body) || body.error !== "Передайте от 1 до 3000 реплик заседания") {
    throw new Error("По этому адресу сервер разбора не отвечает.")
  }
}

function record(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null
}

function readBody(response: FetchResponse): unknown {
  try { return response.json<unknown>() }
  catch { throw new Error("Сервер вернул неверный результат.") }
}

export async function analyzeDisagreements(connection: DisagreementConnection,
  source: readonly Turn[], revision: number,
): Promise<Analysis> {
  if (source.length > 3000) throw new Error("Сервер принимает до 3000 реплик за один разбор.")
  const speakers = new Map<string, string>()
  const turns = source.map((turn, index) => {
    const speaker = turn.speakerId
    if (speaker && !speakers.has(speaker)) speakers.set(speaker, "speaker-" + (speakers.size + 1))
    return { id: index + 1, speakerId: speaker ? speakers.get(speaker)! : "unknown", text: turn.text }
  })
  const response = await request(connection, turns, 16 * 60_000)
  if (response.status !== 200) throw new Error("Сервер не завершил разбор.")
  const result = readBody(response)
  if (!record(result) || !Array.isArray(result.disagreements)) throw new Error("Сервер вернул неверный результат.")

  const questionIds = new Set<string>()
  const questions: Analysis["questions"][number][] = []
  const validId = (id: unknown): id is number => typeof id === "number"
    && Number.isSafeInteger(id) && id >= 1 && id <= source.length
  for (const card of result.disagreements) {
    if (!record(card) || !Array.isArray(card.turnIds) || card.turnIds.length !== 2
      || !card.turnIds.every(validId) || card.turnIds[0] === card.turnIds[1]
      || !Array.isArray(card.askTurnIds) || card.askTurnIds.length < 1 || card.askTurnIds.length > 2
      || !card.askTurnIds.every(id => validId(id) && (card.turnIds as number[]).includes(id))
      || typeof card.question !== "string" || !/^[^?\r\n]{1,649}\?$/u.test(card.question.trim())) {
      throw new Error("Сервер вернул вопрос без точных ссылок на реплики.")
    }
    const [left, right] = [...card.turnIds].sort((a, b) => a - b)
    const key = JSON.stringify([left, right])
    if (questionIds.has(key)) continue
    questionIds.add(key)
    questions.push({ turnIds: [source[left - 1].id, source[right - 1].id],
      askTurnIds: [...new Set<number>(card.askTurnIds)].map(id => source[id - 1].id),
      question: card.question.trim(), topic: "Расхождение" })
  }
  return { revision, summary: "", summaryTurnIds: [], questions }
}
