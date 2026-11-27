export type Entry = {
  id: string
  date: string
  title: string
  quotes: [string, string]
  summary: string
  question: string
  folder?: string
  revision?: number
  speakers?: [string, string]
  note?: string
  agreement?: { answer: string; confirmed: [boolean, boolean] }
}

export type Journal = { entries: Entry[]; folders: string[] }

const key = "meeting.history.v1"

function isPair<T>(value: unknown, item: (value: unknown) => value is T): value is [T, T] {
  return Array.isArray(value) && value.length === 2 && value.every(item)
}

const isString = (value: unknown): value is string => typeof value === "string"
const isBoolean = (value: unknown): value is boolean => typeof value === "boolean"

function isAgreement(value: unknown): value is NonNullable<Entry["agreement"]> {
  if (typeof value !== "object" || value === null) return false
  const agreement = value as Record<string, unknown>
  return isString(agreement.answer) && isPair(agreement.confirmed, isBoolean)
}

function isEntry(value: unknown): value is Entry {
  if (typeof value !== "object" || value === null) return false
  const entry = value as Record<string, unknown>
  return typeof entry.id === "string" && typeof entry.date === "string"
    && typeof entry.title === "string" && typeof entry.summary === "string"
    && typeof entry.question === "string"
    && (entry.folder === undefined || typeof entry.folder === "string")
    && (entry.revision === undefined || (Number.isSafeInteger(entry.revision) && Number(entry.revision) > 0))
    && isPair(entry.quotes, isString)
    && (entry.speakers === undefined || isPair(entry.speakers, isString))
    && (entry.note === undefined || isString(entry.note))
    && (entry.agreement === undefined || isAgreement(entry.agreement))
}

export function loadHistory(): Journal {
  const raw = localStorage.getItem(key)
  if (raw === null) return { entries: [], folders: [] }
  const saved = JSON.parse(raw)
  if (saved?.schemaVersion !== 1 || !Array.isArray(saved.entries) || !saved.entries.every(isEntry)
    || (saved.folders !== undefined && (!Array.isArray(saved.folders) || !saved.folders.every(isString)))) {
    throw new Error("Unsupported meeting history")
  }
  const entries: Entry[] = saved.entries
  const folders = new Set<string>(saved.folders ?? [])
  for (const entry of entries) if (entry.folder) folders.add(entry.folder)
  folders.delete("")
  return { entries, folders: [...folders] }
}

export function persistHistory(journal: Journal): void {
  localStorage.setItem(key, JSON.stringify({ schemaVersion: 1, ...journal }))
}

export const isOpenQuestion = (entry: Entry) =>
  Boolean(entry.question.trim()) && !entry.agreement?.confirmed.every(Boolean)
