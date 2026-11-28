import config from "../expectations/instructions.json" with { type: "json" }

const labels = ["Участник 1", "Участник 2"]
export const maxTranscriptBytes = 512 * 1024

export function transcriptForServer(turns) {
  const speakers = new Map()
  return turns.map(({ id, speakerId, text, splitNegation }) => {
    if (!speakers.has(speakerId)) speakers.set(speakerId, labels[speakers.size])
    const label = speakers.get(speakerId)
    if (!label) throw Error("Выберите разговор двух участников")
    return { id, speakerId: label, text, ...(splitNegation ? { splitNegation: true } : {}) }
  })
}

export function readTranscript(body) {
  if (!Array.isArray(body?.turns) || !body.turns.length || body.turns.length > 500) {
    throw Error("Передайте от 1 до 500 реплик")
  }
  const ids = new Set()
  return body.turns.map(turn => {
    if (!turn || !Number.isSafeInteger(turn.id) || turn.id < 1 || ids.has(turn.id) ||
        !labels.includes(turn.speakerId) || typeof turn.text !== "string" ||
        !turn.text.trim() || turn.text.length > 8000) {
      throw Error("Проверьте номера, текст и говорящих в расшифровке")
    }
    ids.add(turn.id)
    return { id: turn.id, speakerId: turn.speakerId, text: turn.text,
      ...(turn.splitNegation === true ? { splitNegation: true } : {}) }
  })
}

export function reportForClient(report) {
  const card = ({ topic, turnIds, explanation, problem, question, agreement }) =>
    ({ topic, turnIds, explanation, problem, question, agreementId: agreement?.id })
  return { candidates: report.candidates.map(card), resolved: (report.resolved ?? []).map(card) }
}

// The server can refer to local IDs. Only the local transcript can provide a
// speaker name, full quotation, or point in the original recording.
export function attachEvidence(report, turns, revision) {
  const byId = new Map(turns.map(turn => [turn.id, turn]))
  const speakers = new Map(transcriptForServer(turns).map(turn => [turn.speakerId, byId.get(turn.id).speakerId]))
  const names = text => text.replace(/Участник [12](?!\d)/gu, label => speakers.get(label) ?? label)
  const cards = (list, settled) => list.map(item => {
    if (!item || !Array.isArray(item.turnIds) || item.turnIds.length !== 2 ||
        !config.topics.includes(item.topic) || typeof item.explanation !== "string" ||
        typeof item.question !== "string" || (item.problem != null && typeof item.problem !== "string")) {
      throw Error("Сервер вернул некорректное расхождение")
    }
    const evidence = item.turnIds.map(id => byId.get(id))
    const agreement = settled ? byId.get(item.agreementId) : undefined
    if (evidence.some(turn => !turn) || evidence[0].speakerId === evidence[1].speakerId || (settled && !agreement)) {
      throw Error("В ответе сервера указаны неизвестные или несовместимые реплики")
    }
    return { topic: item.topic, turnIds: item.turnIds, evidence, agreement,
      explanation: names(item.explanation), question: names(item.question), problem: item.problem && names(item.problem) }
  })
  if (!Array.isArray(report?.candidates) || !Array.isArray(report.resolved)) {
    throw Error("Сервер вернул некорректный отчёт")
  }
  return { revision, candidates: cards(report.candidates, false), resolved: cards(report.resolved, true) }
}
