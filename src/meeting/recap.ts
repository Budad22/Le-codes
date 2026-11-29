import type { Message } from "./dialogue"
import type { Analysis } from "../contracts/meeting-engine"
import { queueRecap, recapResult, releaseRecap } from "./recap.server"

export const modelRecapVersion = 103
export type ModelReview = Pick<Analysis, "summary" | "questions">

function decodeReview(result: string, source: readonly Message[]): ModelReview | undefined {
  const value = JSON.parse(result)
  if (typeof value?.summary !== "string" || !value.summary.trim() || !Array.isArray(value.questions)) return
  const questions = value.questions.flatMap((item: { text?: unknown; turnIds?: unknown }) => {
    const ids = item?.turnIds
    const text = typeof item?.text === "string" ? item.text.trim() : ""
    if (!Array.isArray(ids) || (ids.length !== 1 && ids.length !== 2) || new Set(ids).size !== ids.length
      || !ids.every(id => Number.isSafeInteger(id) && id > 0 && id <= source.length)
      || !/^[^?\r\n]{3,239}\?$/u.test(text)) return []
    const first = source[ids[0] - 1].id
    const turnIds = ids.length === 1 ? [first] as const : [first, source[ids[1] - 1].id] as const
    return [{ turnIds, topic: "Уточнение", question: text }]
  })
  return { summary: value.summary.trim(), questions }
}

export async function reviewWithModel(
  messages: readonly Message[],
  active: () => boolean,
): Promise<ModelReview | undefined> {
  const source = messages.filter(message => message.text.trim())
  if (!source.length || source.length > 3000 || !active()) return
  const turns = source.map(({ text, speaker }, index) => ({
    id: index + 1,
    speakerId: speaker === null ? "Голос " + (index + 1) : "Участник " + (speaker + 1),
    text: text.trim(),
  }))
  const transcript = JSON.stringify({ version: 1, turns })
  if (transcript.length > 450_000 || turns.some(turn => turn.text.length > 8000)) return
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
        if (current.state === "done") return decodeReview(current.result, source)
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
