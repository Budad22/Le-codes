import type { Turn } from "../contracts/meeting-engine"

export type Speaker = 0 | 1
export type Message = {
  id: string
  speaker: Speaker | null
  text: string
  startMs?: number
  endMs?: number
}

export type Question = {
  id: string
  text: string
  turnIds: string[]
  note?: string
  agreement?: { answer: string; confirmed: [boolean, boolean] }
  answer?: string
  resolved?: boolean
  suggested?: boolean
}

export const isOpenQuestion = (question: Question) =>
  !(question.resolved ?? question.agreement?.confirmed.every(Boolean))

export const questionAnswer = (question: Question) => question.answer ?? question.agreement?.answer ?? ""

export function dialogueForReview(messages: readonly Message[]): Turn[] {
  return messages.map(({ speaker, ...turn }) => ({ ...turn, speakerId: speaker === null ? undefined : String(speaker) }))
}

export function dialogueFromAudio(turns: readonly Turn[]): Omit<Message, "id">[] {
  const speakers = new Map<string, number>()
  return turns.flatMap(turn => {
    const text = turn.text.trim()
    if (!text) return []
    const label = turn.speakerId?.trim()
    const slot = label ? (speakers.get(label) ?? speakers.size) : -1
    if (label) speakers.set(label, slot)
    return [{
      speaker: slot === 0 || slot === 1 ? slot : null,
      text,
      startMs: Number.isFinite(turn.startMs) && (turn.startMs ?? -1) >= 0 ? turn.startMs : undefined,
      endMs: Number.isFinite(turn.endMs) && (turn.endMs ?? -1) >= 0 ? turn.endMs : undefined,
    }]
  })
}
