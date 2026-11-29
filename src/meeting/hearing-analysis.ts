import type { Message, Question } from "./dialogue"
import { transcriptionConnection } from "./transcription"
import type { TranscriptionConnection } from "./transcription"

const storageKey = "meeting.protocol.hearing-analysis.v1"
const previousStorageKey = "meeting.protocol.disagreements.v1"
const analysisPath = "/v1/hearing/analysis"
const maxRequestBytes = 512 * 1024

const unreachable = "Сервер разбора недоступен. Проверьте адрес и подключение."

export { transcriptionConnection as hearingServerConnection }

export async function readHearingServer(): Promise<TranscriptionConnection | null> {
  try {
    const saved = await secureStorage.get(storageKey) ?? await secureStorage.get(previousStorageKey)
    if (!saved) return null
    const { origin, token } = JSON.parse(saved)
    return transcriptionConnection(origin, token)
  } catch { return null }
}

export async function saveHearingServer(connection: TranscriptionConnection | null) {
  if (connection) await secureStorage.set(storageKey, JSON.stringify(connection))
  else {
    await secureStorage.remove(previousStorageKey)
    await secureStorage.remove(storageKey)
  }
}

function utf8Length(value: string) {
  let length = 0
  for (const character of value) {
    const code = character.codePointAt(0) ?? 0
    length += code < 0x80 ? 1 : code < 0x800 ? 2 : code < 0x10000 ? 3 : 4
  }
  return length
}

function jsonObject(value: unknown): Record<string, unknown> | undefined {
  return value !== null && typeof value === "object" && !Array.isArray(value)
    ? value as Record<string, unknown> : undefined
}

async function request(connection: TranscriptionConnection, body: string, timeout: number) {
  const response = await fetch(connection.origin + analysisPath, {
    method: "POST", headers: { Authorization: "Bearer " + connection.token, "Content-Type": "application/json" },
    body, timeout, cache: "no-store",
  }).catch(() => { throw new Error(unreachable) })
  if (response.status === 0) throw new Error(unreachable)
  if (response.status === 401 || response.status === 403) throw new Error("Сервер разбора не принял ключ.")
  if (response.status === 429) throw new Error("Сервер разбора занят. Повторите чуть позже.")
  if (response.status === 413) throw new Error("Сервер разбора принимает до 512 КиБ текста.")
  if (response.status === 404 || response.status === 405) {
    throw new Error("На этом адресе нет API разбора заседаний.")
  }
  if (response.status >= 400 && response.status !== 400) {
    throw new Error("Сервер разбора сейчас не отвечает. Попробуйте снова.")
  }
  let payload
  try { payload = jsonObject(response.json<unknown>()) }
  catch { throw new Error("Сервер разбора вернул неожиданный ответ.") }
  return { status: response.status, payload }
}

export async function checkHearingServer(connection: TranscriptionConnection) {
  // Empty input checks the authenticated route without sending any transcript or starting the model.
  const { status, payload } = await request(connection, JSON.stringify({ turns: [], tasks: ["disagreements"] }), 12_000)
  if (status === 400 && typeof payload?.error === "string" && /1 до 3000 реплик/iu.test(payload.error)) return
  if (status === 200 && Array.isArray(payload?.disagreements)) return
  throw new Error("Сервер разбора вернул неожиданный ответ.")
}

export type HearingFinding = Pick<Question, "text" | "turnIds" | "askTurnIds">

const checks = new WeakMap<readonly Message[], { connection: TranscriptionConnection; result: Promise<HearingFinding[]> }>()

export function findHearingDisagreements(connection: TranscriptionConnection, messages: readonly Message[]) {
  const existing = checks.get(messages)
  if (existing?.connection.origin === connection.origin && existing.connection.token === connection.token) return existing.result
  const result = requestFindings(connection, messages).catch(error => {
    if (checks.get(messages)?.result === result) checks.delete(messages)
    throw error
  })
  checks.set(messages, { connection, result })
  return result
}

async function requestFindings(
  connection: TranscriptionConnection, messages: readonly Message[],
): Promise<HearingFinding[]> {
  const source = messages.filter(message => message.text.trim())
  if (source.length < 2) return []
  if (source.length > 3000 || source.some(message => message.text.length > 8000)) {
    throw new Error("Сервер разбора принимает до 3000 реплик и до 8000 символов в каждой.")
  }
  const turns = source.map(({ speaker, text }, index) => ({
    id: index + 1, speakerId: speaker === null ? "unknown-" + (index + 1) : String(speaker + 1), text: text.trim(),
  }))
  const body = JSON.stringify({ turns, tasks: ["disagreements"] })
  if (utf8Length(body) > maxRequestBytes) throw new Error("Сервер разбора принимает до 512 КиБ текста.")
  const { status, payload } = await request(connection, body, 15 * 60_000)
  if (status !== 200 || !Array.isArray(payload?.disagreements)) {
    throw new Error("Сервер разбора вернул неожиданный ответ.")
  }
  const findings: HearingFinding[] = []
  for (const item of payload.disagreements) {
    const finding = jsonObject(item)
    const linked = finding?.turnIds
    const text = typeof finding?.question === "string" ? finding.question.trim() : ""
    if (!Array.isArray(linked) || linked.length !== 2 || linked[0] === linked[1] ||
      !linked.every(id => Number.isSafeInteger(id) && id > 0 && id <= source.length) || !text || text.length > 500) continue
    const directed = finding?.askTurnIds
    const askTurnIds = Array.isArray(directed) && directed.every(id => linked.includes(id))
      ? [...new Set(directed)].map(id => source[id - 1].id) : undefined
    findings.push({ text, turnIds: linked.map(id => source[id - 1].id), askTurnIds })
    if (findings.length === 60) break
  }
  if (!findings.length && payload.disagreements.length) {
    throw new Error("Сервер разбора вернул вопросы без подходящих реплик.")
  }
  return findings
}

export function mergeHearingFindings(
  current: readonly Question[], findings: readonly HearingFinding[], nextId: () => string,
): Question[] {
  const key = ({ text, turnIds }: HearingFinding) => JSON.stringify([
    [...turnIds].sort(), text.toLowerCase().replace(/[^\p{L}\p{N}]+/gu, ""),
  ])
  const known = new Set(current.map(key))
  const added: Question[] = []
  for (const finding of findings) {
    const signature = key(finding)
    if (known.has(signature)) continue
    known.add(signature)
    added.push({ id: nextId(), ...finding })
  }
  return [...current, ...added]
}
