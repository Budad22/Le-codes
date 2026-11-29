import type { Message } from "./dialogue"
import type { Analysis, SummaryPoint } from "../contracts/meeting-engine"
import type { deviceInference } from "./device-inference"

export const modelRecapVersion = 107
export type ModelReview = Pick<Analysis, "summary" | "summaryPoints" | "questions">

function decodeReview(payload: unknown, source: readonly Message[]): ModelReview | undefined {
  if (typeof payload !== "object" || !payload) return
  const value = payload as Record<string, unknown>
  if (typeof value?.summary !== "string" || !value.summary.trim() || !Array.isArray(value.questions)) return
  function sourceIds(ids: unknown, limit: number): string[] | undefined {
    if (!Array.isArray(ids) || !ids.length || ids.length > limit || new Set(ids).size !== ids.length ||
      !ids.every(id => Number.isSafeInteger(id) && id > 0 && id <= source.length)) return
    return ids.map(id => source[id - 1].id)
  }
  const summaryPoints: SummaryPoint[] = Array.isArray(value.summaryPoints)
    ? value.summaryPoints.flatMap((item: { text?: unknown; turnIds?: unknown }) => {
      const text = typeof item?.text === "string" ? item.text.trim() : ""
      const turnIds = sourceIds(item?.turnIds, 8)
      return text && text.length <= 600 && turnIds ? [{ text, turnIds }] : []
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
  engine: ReturnType<typeof deviceInference>,
  messages: readonly Message[],
  active: () => boolean,
): Promise<ModelReview | undefined> {
  const source = messages.filter(message => message.text.trim())
  if (!source.length || source.length > 3000 || !active()) return
  const result = await engine.run(source, active)
  return active() ? decodeReview(result, source) : undefined
}
