function singleQuestion(text) {
  const line = text?.split(/\r?\n/u).find(part => part.includes("?"))?.trim()
  return line ? line.slice(0, line.indexOf("?") + 1) : "Что нужно уточнить по этим репликам?"
}

export function questionsForReview(turns, report, previous) {
  const byId = new Map(turns.map(turn => [turn.id, turn]))
  const seen = new Set()
  const old = new Map((previous?.revision === report.revision ? previous.questions : []).map(q => [q.id, q]))
  const questions = []
  // An engine prediction about agreement cannot settle a question in the UI.
  for (const card of report.disagreements ?? [...report.candidates, ...(report.resolved ?? [])]) {
    if (card.turnIds.length !== 2 || new Set(card.turnIds).size !== 2) continue
    const evidence = card.turnIds.map(id => byId.get(id))
    if (evidence.some(turn => !turn)) continue
    const id = JSON.stringify([...card.turnIds].sort())
    if (seen.has(id)) continue
    seen.add(id)
    const question = singleQuestion(card.question)
    const saved = old.get(id)
    const addressees = [...new Set((card.askTurnIds ?? []).map(id => byId.get(id)?.speakerId).filter(Boolean))]
    questions.push({ id, turnIds: card.turnIds, evidence, question, addressees,
      closed: Boolean(saved?.closed && saved.question === question) })
  }
  return { revision: report.revision, questions }
}
