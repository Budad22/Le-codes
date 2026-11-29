import { summarizeHearing } from "../../src/meeting/hearing-summary.ts"

// Speech recognition can split an unfinished sentence at a pause. Preserve all its citations.
export function groundedPoints(group, choices) {
  const joined = []
  const citations = new Map()
  for (const turn of group) {
    const last = joined.at(-1)
    if (last && last.speakerId === turn.speakerId && !/[.!?…]$/u.test(last.text)) {
      last.text += " " + turn.text
      citations.get(last.id).push(turn.id)
    } else {
      joined.push({ ...turn })
      citations.set(turn.id, [turn.id])
    }
  }
  const fallback = summarizeHearing(joined, [], choices)
  if (!fallback.summaryPoints.length) return [{ text: fallback.summary, turnIds: [...new Set(group.map(turn => turn.id))] }]
  return fallback.summaryPoints.map(point => ({
    text: point.text,
    turnIds: [...new Set(point.turnIds.flatMap(id => citations.get(id) ?? [id]))],
  }))
}
