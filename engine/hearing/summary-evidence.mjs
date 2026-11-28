const segmenter = new Intl.Segmenter("ru", { granularity: "sentence" })
const courtRuling = /^(?:также\s+)?(?:суд(?:\s+на месте)?(?:\s+с уч[её]том мнения сторон)?|председательствующ(?:ий|ая))\s+(?:(?:постановил|определил|решил|удовлетворил|отказал|назначил|отложил|приобщил|признал|взыскал|прекратил|оправдал|освободил|оставил)[аи]?|постановляет|определяет|отказывает|удовлетворяет|приобщает|не возражает)(?!\p{L})/iu
const directRuling = /^(?:постановляю|определяю|в удовлетворении [^.!?]{1,220} отказать|ходатайств[оа] [^.!?]{1,220} удовлетворить)(?!\p{L})/iu
const finding = /^(?:суд(?:ья)?|председательствующ\p{L}*)\s+[^.!?]{0,85}?(?<!\p{L})установил[а]?(?!\p{L})/iu
const announcedRuling = /^суд\s+на месте\s+(?:постановил|определил)(?!\p{L})/iu
const quote = /^(?:цитирую|зачитываю|из решения|в (?:протоколе|решении|документе)\s+указано|оглас(?:им|ить)\s+(?:предыдущее|ранее принятое))/iu
const followTime = /^в\s+\d{1,2}(?:[:.]\d{2}|\s+час\p{L}*)(?!\d)/iu
const dateEnd = /\d{1,2}\s+\p{L}{3,}(?:\s+\d{4}(?:\s+года)?)?$/iu

function sentences(text) {
  return [...segmenter.segment(text)].map(({ segment }) => segment.trim())
    .filter(sentence => /\p{L}/u.test(sentence) && !sentence.endsWith("?"))
}

export function courtDecisionClaim(text) {
  return sentences(text).some(sentence => courtRuling.test(sentence) || directRuling.test(sentence) || finding.test(sentence))
}

export function courtDecisionSource(turn) {
  if (turn.role && turn.role !== "судья" || quote.test(turn.text.trim())) return ""
  const parts = sentences(turn.text)
  const confirmed = turn.role === "судья" || parts.some(sentence => announcedRuling.test(sentence))
  return parts.filter(sentence => confirmed
    ? courtRuling.test(sentence) || directRuling.test(sentence) || finding.test(sentence)
    : announcedRuling.test(sentence)).join(" ")
}

const stages = [
  ["открытие", /судебное заседание (?:(?:объявляется|объявлено|является) )?открыт\p{L}*|(?:открыва(?:ет|ю)|открыл[а]?) (?:судебное )?заседание/iu],
  ["возобновление", /судебное заседание (?:возобновл\p{L}*|продолжается)|возобновля(?:ет|ю) судебное заседание/iu],
  ["перерыв", /(?:суд(?:ья)? |^)объявля(?:ет|ю) перерыв|судом объявлен перерыв|суд(?:ья)? объявил[а]? перерыв/iu],
  ["совещание", /суд удаля(?:ется|лся) в совещательн\p{L}*|суд удалился в совещательн\p{L}*/iu],
  ["закрытие", /судебное заседание (?:(?:объявляется|объявлено|является) )?закрыт\p{L}*|(?:закрыва(?:ет|ю)|закрыл[а]?) (?:судебное )?заседание/iu],
]
const stageStart = /^(?:судебное заседание|открываю|продолжаю|возобновляю|объявляю|суд (?:объяв|удал)|судом объявлен|закрываю)/iu

export function hearingStages(text) {
  return stages.filter(([, pattern]) => pattern.test(text)).map(([stage]) => stage)
}

const spokenRole = /^(государственный обвинитель|председательствующ(?:ий|ая)|судья|прокурор|секретарь|защитник|адвокат|защита|подсудим(?:ый|ая)|свидетель|истец|ответчик|потерпевш(?:ий|ая)|эксперт|представитель)\s+(?:сообщ|говор|указ|прос|поясн|поддерж|отвеч|ответ|заяв|сказ|возраж|отмет|подтверд)/iu
const roleAlias = new Map([
  ["государственный обвинитель", "прокурор"], ["председательствующий", "судья"], ["председательствующая", "судья"],
  ["защита", "защитник"], ["адвокат", "защитник"], ["подсудимая", "подсудимый"], ["потерпевшая", "потерпевший"],
])

export function groundedAttribution(text, sources, labels) {
  const named = text.match(spokenRole)?.[1]
  if (!named || !sources.every(turn => turn.speakerId === sources[0].speakerId)) return text
  const role = named.toLowerCase()
  const known = sources.find(turn => turn.role)?.role
  if (known === (roleAlias.get(role) ?? role)) return text
  const speaker = known ? known[0].toUpperCase() + known.slice(1) : labels.get(sources[0].speakerId)
  return speaker + text.slice(named.length)
}

const restraint = /мер[аеуы]\s+пресечения|подписк[аеуи]\s+о\s+невыезде/iu
const violationCause = /(?<!\p{L})(?:(не)\s+)?(?:из-за|в связи с|за)\s+наруш/iu

export function supportedRestraintCause(text, sources) {
  const cause = text.match(violationCause)
  if (!cause || !restraint.test(text)) return true
  return sources.some(turn => sentences(turn.text).some(sentence => {
    const stated = sentence.match(violationCause)
    return restraint.test(sentence) && stated && Boolean(stated[1]) === Boolean(cause[1])
  }))
}

const courtNextStep = /^(?:представьте|вызовем|направим|истребуем|вопрос .{1,130} (?:будет рассмотрен|обсудим)|суд рассмотрит|на обсуждение ставится вопрос)(?!\p{L})/iu
const participantMotion = /^(?:прошу|ходатайствую|возражаю|поддерживаю представление)(?!\p{L})/iu
const sentRequest = /^(?:ранее\s+)?суд(?:ом)?\s+[^.!?]{0,125}?(?:направил[аи]?|направлены)\s+(?:(?:два|две|несколько|\d+)\s+)?запрос/iu
const evidenceLimit = /не представляется возможным|не располага(?:ет|ют)|отсутствуют сведения/iu
const evidenceMaterial = /документ|выписк|справк|копи|сведени/iu

export function missedProcedure(turns, covered) {
  const items = []
  for (const [index, turn] of turns.entries()) {
    if (covered.has(turn.id) || quote.test(turn.text.trim())) continue
    const parts = sentences(turn.text)
    const previous = turns[index - 1]
    if (parts.length && previous?.speakerId === turn.speakerId && followTime.test(turn.text) &&
        dateEnd.test(previous.text) && courtDecisionClaim(previous.text) && !quote.test(previous.text)) {
      const context = covered.has(previous.id) ? [] : [previous.text]
      items.push({ kind: "ход заседания", text: [...context, ...parts].join(" "), turnIds: [previous.id, turn.id] })
      continue
    }
    const evidence = parts.filter(sentence => sentRequest.test(sentence) ||
      (evidenceLimit.test(sentence) && evidenceMaterial.test(sentence)))
    if (evidence.length) {
      items.push({ kind: "доказательство", text: `${turn.speakerId} — «${evidence.join(" ")}»`, turnIds: [turn.id] })
      continue
    }
    if (!turn.role) continue
    const court = turn.role === "судья"
    const selected = parts.filter(sentence => (court ? courtNextStep : participantMotion).test(sentence))
    if (!selected.length) continue
    const title = turn.role[0].toUpperCase() + turn.role.slice(1)
    const kind = court ? "ход заседания" : selected.some(sentence => /^(?:прошу|ходатайствую)(?!\p{L})/iu.test(sentence))
      ? "ходатайство" : "объяснения"
    items.push({ kind,
      text: court ? selected.join(" ") : `${title} — «${selected.join(" ")}»`, turnIds: [turn.id] })
  }
  return items
}

export function authoredCourtSummary(turns) {
  const items = []
  for (const [index, turn] of turns.entries()) {
    if (turn.role && turn.role !== "судья" || quote.test(turn.text.trim())) continue
    let decision = courtDecisionSource(turn)
    if (decision) {
      const turnIds = [turn.id]
      const next = turns[index + 1]
      if (next && dateEnd.test(decision) && next.speakerId === turn.speakerId && followTime.test(next.text)) {
        decision += " " + sentences(next.text).join(" ")
        turnIds.push(next.id)
      }
      items.push({ kind: "решение суда", text: decision, turnIds })
    }
    for (const sentence of sentences(turn.text)) {
      if (!stageStart.test(sentence) || !hearingStages(sentence).length) continue
      items.push({ kind: "ход заседания", text: sentence, turnIds: [turn.id] })
    }
  }
  return items
}
