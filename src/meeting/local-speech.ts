import type { Turn } from "../contracts/meeting-engine"

function record(value: unknown): value is Record<string, unknown> {
  return value !== null && typeof value === "object"
}

export function decodeLocalTurns(value: unknown): Turn[] {
  if (!Array.isArray(value)) throw new Error("invalid_audio")
  return value.flatMap((turn, index) => {
    if (!record(turn) || typeof turn.text !== "string" || !turn.text.trim()) return []
    const startMs = typeof turn.startMs === "number" && Number.isFinite(turn.startMs) && turn.startMs >= 0
      ? turn.startMs : undefined
    const endMs = typeof turn.endMs === "number" && Number.isFinite(turn.endMs) && turn.endMs >= (startMs ?? 0)
      ? turn.endMs : undefined
    return [{
      id: "audio-" + index, text: turn.text.trim(), startMs, endMs,
      speakerId: typeof turn.speakerId === "string" && turn.speakerId !== "Говорящий не определён" ? turn.speakerId : undefined,
    }]
  })
}
