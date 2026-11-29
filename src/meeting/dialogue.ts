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
  askTurnIds?: string[]
  note?: string
  agreement?: { answer: string; confirmed: [boolean, boolean] }
  answer?: string
  resolved?: boolean
  suggested?: boolean
}

export const isOpenQuestion = (question: Question) =>
  !(question.resolved ?? question.agreement?.confirmed.every(Boolean))

export const questionAnswer = (question: Question) => question.answer ?? question.agreement?.answer ?? ""

export function nextOpenQuestion(questions: readonly Question[], id: string) {
  const position = questions.findIndex(question => question.id === id)
  return questions.slice(position + 1).find(isOpenQuestion) ?? questions.slice(0, Math.max(0, position)).find(isOpenQuestion)
}

export function updateDialogueMessage(messages: Message[], questions: Question[], message: Message) {
  return {
    messages: messages.map(item => item.id === message.id ? message : item),
    questions: questions.flatMap(item => {
      if (!item.turnIds.includes(message.id)) return [item]
      if (item.suggested && !item.note && !item.agreement && !item.answer) return []
      const agreement = item.agreement
        ? { ...item.agreement, confirmed: [false, false] as [boolean, boolean] } : undefined
      return [{ ...item, suggested: false, resolved: false, agreement }]
    }),
  }
}

export function removeDialogueMessages(messages: Message[], questions: Question[], ids: readonly string[]) {
  const removed = new Set(ids)
  return {
    messages: messages.filter(message => !removed.has(message.id)),
    questions: questions.flatMap(question => {
      const turnIds = question.turnIds.filter(id => !removed.has(id))
      if (turnIds.length === question.turnIds.length) return [question]
      if (!turnIds.length || (question.suggested && !questionAnswer(question) && !question.note)) return []
      return [{ ...question, turnIds,
        ...(question.askTurnIds ? { askTurnIds: question.askTurnIds.filter(id => !removed.has(id)) } : {}) }]
    }),
  }
}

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
