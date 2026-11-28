import type { Message } from "./dialogue"
import { queueRecap, recapResult, releaseRecap } from "./recap.server"

export const modelRecapVersion = 102

export async function summarizeWithModel(
  messages: readonly Message[],
  active: () => boolean,
): Promise<string | undefined> {
  const transcript = messages.filter(message => message.text.trim()).map(({ text, speaker }) => {
    const label = speaker === null ? "Голос" : "Участник " + (speaker + 1)
    return label + ": " + text.trim().replace(/\s+/gu, " ")
  }).join("\n")
  if (!transcript || transcript.length > 450_000 || !active()) return
  const key = Date.now().toString(36) + "-" + Math.random().toString(36).slice(2)
  let id: number | undefined
  try {
    id = await queueRecap(transcript, key)
    const deadline = Date.now() + 8 * 60_000
    let failures = 0
    while (active() && Date.now() < deadline) {
      try {
        const current = await recapResult(id)
        if (!active()) return
        if (current.state === "done") return current.result || undefined
        if (current.state === "failed") return
        failures = 0
      } catch (error) {
        if (!(error instanceof RpcError) || ![0, 429, 502, 503, 504].includes(error.status)) throw error
        if (++failures === 3) return
      }
      await new Promise<void>(resolve => setTimeout(resolve, 2500))
    }
  } catch { /* The on-device protocol remains available. */ }
  finally { if (id !== undefined) await releaseRecap(id).catch(() => {}) }
}
