import type { Message, Question } from "./dialogue"
import type { SummaryPoint } from "../contracts/meeting-engine"

export type Entry = {
  id: string
  date: string
  title: string
  messages: Message[]
  questions: Question[]
  summary: string
  summaryVersion?: number
  analysisOrigin?: string
  summaryPoints?: readonly SummaryPoint[]
  folders: string[]
  revision?: number
  speakers?: [string, string]
  audioName?: string
  exampleAudioId?: string
  audioDevice?: boolean
  audioJob?: string
}

export type Journal = { entries: Entry[]; folders: string[] }

const key = "meeting.history.v1"

function record(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null
}

const text = (value: unknown): value is string => typeof value === "string"

function pair<T>(value: unknown, item: (value: unknown) => value is T): value is [T, T] {
  return Array.isArray(value) && value.length === 2 && value.every(item)
}

function agreement(value: unknown): value is NonNullable<Question["agreement"]> {
  return record(value) && text(value.answer)
    && pair(value.confirmed, (item): item is boolean => typeof item === "boolean")
}

function timestamp(value: unknown) {
  return value === undefined || (typeof value === "number" && Number.isFinite(value) && value >= 0)
}

function message(value: unknown): value is Message {
  return record(value) && text(value.id) && text(value.text)
    && (value.speaker === null || value.speaker === 0 || value.speaker === 1)
    && timestamp(value.startMs) && timestamp(value.endMs)
}

function question(value: unknown): value is Question {
  return record(value) && text(value.id) && text(value.text)
    && Array.isArray(value.turnIds) && value.turnIds.length > 0 && value.turnIds.every(text)
    && (value.askTurnIds === undefined || (Array.isArray(value.askTurnIds) &&
      value.askTurnIds.every(id => text(id) && (value.turnIds as string[]).includes(id))))
    && (value.note === undefined || text(value.note))
    && (value.agreement === undefined || agreement(value.agreement))
    && (value.answer === undefined || text(value.answer))
    && (value.resolved === undefined || typeof value.resolved === "boolean")
    && (value.suggested === undefined || typeof value.suggested === "boolean")
}

function readEntry(value: unknown): Entry {
  if (!record(value) || !text(value.id) || !text(value.date) || !text(value.title)
    || !text(value.summary) || !(value.folder === undefined || text(value.folder))
    || (value.folders !== undefined && (!Array.isArray(value.folders) || !value.folders.every(text)))
    || (value.audioName !== undefined && !text(value.audioName))
    || (value.exampleAudioId !== undefined && !text(value.exampleAudioId))
    || (value.audioDevice !== undefined && typeof value.audioDevice !== "boolean")
    || (value.audioJob !== undefined && !text(value.audioJob))
    || !(value.speakers === undefined || pair(value.speakers, text))
    || !(value.revision === undefined || (typeof value.revision === "number"
      && Number.isSafeInteger(value.revision) && value.revision > 0))) {
    throw new Error("Invalid meeting")
  }
  const { id, date, title, summary, folder, speakers, revision, audioName, exampleAudioId, audioDevice, audioJob } = value
  const summaryVersion = typeof value.summaryVersion === "number" ? value.summaryVersion : undefined
  const folders = [...new Set((value.folders as string[] | undefined) ?? (folder ? [folder] : []))].filter(Boolean)
  const displayTitle = title === "Встреча от " + date ? "Заседание от " + date : title
  const analysisOrigin = typeof value.analysisOrigin === "string" ? value.analysisOrigin : undefined
  const base = { id, date, title: displayTitle, summary, summaryVersion, analysisOrigin, folders, speakers, revision,
    audioName, exampleAudioId, audioDevice, audioJob }
  if (value.messages === undefined && value.questions === undefined) {
    if (!pair(value.quotes, text) || !text(value.question) || !(value.note === undefined || text(value.note))
      || !(value.agreement === undefined || agreement(value.agreement))) throw new Error("Invalid old meeting")
    const quotes = value.quotes
    const messages = ([0, 1] as const).filter(i => quotes[i].trim()).map(speaker => ({
      id: "old-" + speaker, speaker, text: quotes[speaker],
    }))
    const questions = value.question.trim() && messages.length ? [{
      id: "old-question", text: value.question, turnIds: messages.map(item => item.id),
      note: value.note, agreement: value.agreement,
    }] : []
    return { ...base, messages, questions }
  }
  if (!Array.isArray(value.messages) || !value.messages.every(message)
    || !Array.isArray(value.questions) || !value.questions.every(question)) throw new Error("Invalid dialogue")
  const ids = new Set(value.messages.map(item => item.id))
  if (ids.size !== value.messages.length || new Set(value.questions.map(item => item.id)).size !== value.questions.length
    || value.questions.some(item => item.turnIds.some(anchor => !ids.has(anchor)))) throw new Error("Invalid message links")
  const summaryPoints = Array.isArray(value.summaryPoints) ? value.summaryPoints.filter((point): point is SummaryPoint =>
    record(point) && text(point.text) && Boolean(point.text.trim()) && point.text.length <= 500 &&
    (point.section === undefined || text(point.section)) && Array.isArray(point.turnIds) &&
    point.turnIds.length > 0 && point.turnIds.length <= 6 && new Set(point.turnIds).size === point.turnIds.length &&
    point.turnIds.every(id => text(id) && ids.has(id))) : undefined
  return { ...base, messages: value.messages, questions: value.questions, summaryPoints }
}

export function decodeHistory(raw: string | null): { journal: Journal; damaged: boolean } {
  if (raw === null) return { journal: { entries: [], folders: [] }, damaged: false }
  const saved = JSON.parse(raw)
  if (saved?.schemaVersion !== 1 || !Array.isArray(saved.entries)
    || (saved.folders !== undefined && (!Array.isArray(saved.folders) || !saved.folders.every(text)))) {
    throw new Error("Invalid history")
  }
  const entries: Entry[] = []
  const ids = new Set<string>()
  const folders = new Set<string>(saved.folders ?? [])
  let damaged = false
  for (const item of saved.entries as unknown[]) {
    try {
      const entry = readEntry(item)
      if (ids.has(entry.id)) { damaged = true; continue }
      ids.add(entry.id)
      entries.push(entry)
      for (const folder of entry.folders) folders.add(folder)
    } catch { damaged = true }
  }
  folders.delete("")
  return { journal: { entries, folders: [...folders] }, damaged }
}

export function loadHistory() {
  return decodeHistory(localStorage.getItem(key))
}

export function persistHistory(journal: Journal): void {
  localStorage.setItem(key, JSON.stringify({ schemaVersion: 1, ...journal }))
}
