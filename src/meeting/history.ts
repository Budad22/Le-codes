export type Entry = {
  id: string
  date: string
  title: string
  quotes: [string, string]
  summary: string
  question: string
  folder?: string
}

const key = "meeting.history.v1"

function isEntry(value: unknown): value is Entry {
  if (typeof value !== "object" || value === null) return false
  const entry = value as Record<string, unknown>
  return typeof entry.id === "string" && typeof entry.date === "string"
    && typeof entry.title === "string" && typeof entry.summary === "string"
    && typeof entry.question === "string"
    && (entry.folder === undefined || typeof entry.folder === "string")
    && Array.isArray(entry.quotes)
    && entry.quotes.length === 2 && entry.quotes.every((quote: unknown) => typeof quote === "string")
}

export function loadHistory(): Entry[] {
  const raw = localStorage.getItem(key)
  if (raw === null) return []
  const saved = JSON.parse(raw)
  if (saved?.schemaVersion !== 1 || !Array.isArray(saved.entries) || !saved.entries.every(isEntry)) {
    throw new Error("Unsupported meeting history")
  }
  return saved.entries
}

export function saveEntry(entry: Entry, entries: readonly Entry[]): Entry[] {
  const next = entries.some(item => item.id === entry.id)
    ? entries.map(item => item.id === entry.id ? entry : item)
    : [entry, ...entries]
  localStorage.setItem(key, JSON.stringify({ schemaVersion: 1, entries: next }))
  return next
}
