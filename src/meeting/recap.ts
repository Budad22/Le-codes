import type { Message } from "./dialogue"
import { queueRecap, recapResult, releaseRecap } from "./recap.server"

export const modelRecapVersion = 101

export function isModelRecapVersion(version?: number) {
  return version === 100 || version === modelRecapVersion
}

export async function summarizeWithModel(messages: readonly Message[]): Promise<string | undefined> {
  const transcript = messages.map(({ text, speaker }) => {
    const label = speaker === null ? "Голос" : "Участник " + (speaker + 1)
    return label + ": " + text.trim().replace(/\s+/gu, " ")
  }).join("\n")
  if (!transcript || transcript.length > 450_000) return
  const key = Date.now().toString(36) + "-" + Math.random().toString(36).slice(2)
  let id: number | undefined
  try {
    id = await queueRecap(transcript, key)
    const deadline = Date.now() + 8 * 60_000
    while (Date.now() < deadline) {
      const current = await recapResult(id).catch(() => undefined)
      if (current?.state === "done") return current.result || undefined
      if (current?.state === "failed") return
      await new Promise<void>(resolve => setTimeout(resolve, 2500))
    }
  } catch { /* The on-device protocol remains available. */ }
  finally { if (id !== undefined) void releaseRecap(id).catch(() => {}) }
}
