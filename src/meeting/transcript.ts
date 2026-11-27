import type { Turn } from "../contracts/meeting-engine"

export function splitTranscript(turns: readonly Turn[]) {
  const speakers: [string[], string[]] = [[], []]
  const unassigned: string[] = []
  const ids = new Map<string, number>()
  for (const turn of turns) {
    const text = turn.text.trim()
    if (!text) continue
    const speaker = turn.speakerId?.trim()
    if (!speaker) {
      unassigned.push(text)
      continue
    }
    const slot = ids.get(speaker) ?? ids.size
    ids.set(speaker, slot)
    if (slot === 0 || slot === 1) speakers[slot].push(text)
    else unassigned.push(text)
  }
  return { speakers, unassigned }
}
