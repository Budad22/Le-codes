import config from "./instructions.json" with { type: "json" }
import { meetingContexts } from "./context.mjs"
import { fitsTimeBound } from "./time-bounds.mjs"
import { acceptsProposal } from "./summary.mjs"

function reassertsOwnPosition(evidence, closing) {
  if (closing.text.trimEnd().endsWith("?")) return true
  if (/(?:не соглас(?:ен|на|ны)|остаюсь при сво[её]м|по-прежнему настаиваю)/iu.test(closing.text)) return true
  if (acceptsProposal(closing.text)) return false
  const own = evidence.find(t => t.speakerId === closing.speakerId)
  const other = evidence.find(t => t !== own)
  if (!own || !other) return true
  const terms = text => new Set((text.toLowerCase().replaceAll("ё", "е").match(/[а-я\d]+/gu) ?? [])
    .filter(w => /\d/u.test(w) || (w.length >= 4 && !["было", "была", "были", "меня", "этот", "этого",
      "кажется", "думаю", "просто", "менее", "может", "теперь"].includes(w))).map(w => w.slice(0, 5)))
  const current = terms(closing.text), before = terms(own.text), rival = terms(other.text)
  const retains = [...current].some(w => before.has(w) && !rival.has(w))
  const adopts = [...current].some(w => rival.has(w) && !before.has(w))
  const negative = text => /(?:^|[^\p{L}])(?:не|нет|нельзя)(?=$|[^\p{L}])/iu.test(text)
  // Repeating one's own alternative does not settle a disagreement. Leave the
  // original event visible when the proposed closing turn fails this check.
  return retains && !adopts && negative(own.text) === negative(closing.text) &&
    !/(?:соглас|ошиб|поправлюсь|ты прав|вы правы|перепутал|передумал)/iu.test(closing.text)
}

// Each position refers to the local window. Return the recorder's original
// IDs, speakers and times so callers can seek to a quote from a long recording.
export async function findDialogueEvents(turns, complete) {
  const windows = meetingContexts(turns, { compact: true })?.windows ?? [turns]
  const events = new Map()
  for (const window of windows) {
    if (new Set(window.map(t => t.speakerId)).size < 2) continue
    const transcript = window.map((t, i) => (i + 1) + ". " + t.speakerId + ": " + t.text).join("\n")
    const response = await complete(config.events, transcript)
    const rows = JSON.parse(response).issues
    if (!Array.isArray(rows)) throw Error("Не удалось прочитать список расхождений")
    for (const row of rows) {
      if (!Array.isArray(row) || row.length !== 4) continue
      const [first, second, topic, closing] = row
      const positions = [first, second].sort((a, b) => a - b)
      if (!positions.every(i => Number.isInteger(i) && i >= 1 && i <= window.length) ||
          !Number.isInteger(closing) || closing < 0 || closing > window.length ||
          (closing > 0 && closing <= positions[1]) || !config.topics.includes(topic)) continue
      const [left, right] = positions.map(i => window[i - 1])
      if (left.speakerId === right.speakerId || left.splitNegation || right.splitNegation) continue
      if (topic === "срок" && fitsTimeBound(left.text, right.text)) continue
      const evidence = [left, right].map(t => t.original ? { ...t.original, text: t.text } : t)
      const turnIds = evidence.map(t => t.id)
      const finalTurn = window[closing - 1]
      const closingTurn = finalTurn?.original ?? finalTurn
      const agreement = closingTurn && !turnIds.includes(closingTurn.id) && !closingTurn.splitNegation &&
        !reassertsOwnPosition(evidence, closingTurn) ? closingTurn : undefined
      const key = JSON.stringify([turnIds, topic])
      const previous = events.get(key)
      if (!previous || (!previous.agreement && agreement)) {
        events.set(key, { topic, turnIds, evidence, ...(agreement ? { agreement } : {}) })
      }
    }
  }
  return [...events.values()]
}
