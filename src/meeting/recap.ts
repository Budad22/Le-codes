import type { Message } from "./dialogue"
import type { Analysis, SummaryPoint } from "../contracts/meeting-engine"
import { queueRecap, recapResult, releaseRecap } from "./recap.server"

export const modelRecapVersion = 106
export type ModelReview = Pick<Analysis, "summary" | "summaryPoints" | "questions">
let previousReview = Promise.resolve()

function decodeReview(result: string, source: readonly Message[]): ModelReview | undefined {
  const value = JSON.parse(result)
  if (typeof value?.summary !== "string" || !value.summary.trim() || !Array.isArray(value.questions)) return
  function sourceIds(ids: unknown, limit: number): string[] | undefined {
    if (!Array.isArray(ids) || !ids.length || ids.length > limit || new Set(ids).size !== ids.length ||
      !ids.every(id => Number.isSafeInteger(id) && id > 0 && id <= source.length)) return
    return ids.map(id => source[id - 1].id)
  }
  const summaryPoints: SummaryPoint[] = Array.isArray(value.summaryPoints)
    ? value.summaryPoints.flatMap((item: { text?: unknown; turnIds?: unknown }) => {
      const text = typeof item?.text === "string" ? item.text.trim() : ""
      const turnIds = sourceIds(item?.turnIds, 4)
      return text && text.length <= 400 && turnIds ? [{ text, turnIds }] : []
    }) : []
  const questions = value.questions.flatMap((item: { text?: unknown; turnIds?: unknown }) => {
    const ids = sourceIds(item?.turnIds, 2)
    const text = typeof item?.text === "string" ? item.text.trim() : ""
    if (!ids || !/^[^?\r\n]{3,239}\?$/u.test(text)) return []
    const turnIds = ids.length === 1 ? [ids[0]] as const : [ids[0], ids[1]] as const
    return [{ turnIds, topic: "Уточнение", question: text }]
  })
  return { summary: value.summary.trim(), summaryPoints, questions }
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
  // Closing a protocol releases its queue slot before the next protocol submits a job.
  const job = previousReview.then(() => active() ? requestReview(transcript, source, active) : undefined)
  previousReview = job.then(() => undefined, () => undefined)
  return job
}

async function requestReview(transcript: string, source: readonly Message[], active: () => boolean) {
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
