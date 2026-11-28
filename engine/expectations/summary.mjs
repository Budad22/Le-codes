// Extractive recap. Every displayed statement is attributed to a speaker in the supplied revision.
const stopWords = new Set(("это этот этой есть было будет будем будет чтобы когда куда тогда нам вам меня тебя себя " +
  "пока просто очень нужно надо можем будем тоже уже да нет мы вы они для или вот как что кто где " +
  "только еще наша наши наши какой какой-то который сейчас после перед если могу всем всего").split(/\s+/))

const acceptance = /(?:^|[\s,])(?:договорились|соглас(?:ен|на|ны)|принима(?:ю|ем)|принято|подходит|подойд[её]т|зафиксируем|фиксируем|так и сделаем|на том и остановимся|сделаем по-твоему|ты меня уговорила?|вы меня уговорили|ладно[,.…!?—–\s-]+я тоже)(?:[\s,.!?…]|$)/iu
const qualified = /(?:не\s+(?:совсем\s+)?(?:соглас|подход|подойд|принима)|если|пока не|не договорились|ещ[её] не|не могу согласиться)/iu
const reservation = /(?:^|[\s,])(?:но|однако|разве что|при условии|вряд ли|только при|за исключением)(?=[\s,.!?]|$)/iu
const pending = /(?:не знаю|не решили|не решено|ещ[её] не ясно|пока неясно|надо (?:бы )?(?:уточнить|согласовать|выяснить)|нужно (?:ещ[её] )?(?:уточнить|согласовать|выяснить)|верн[её]мся к|обсудим (?:потом|позже)|решим (?:потом|позже|позднее)|оста[её]тся вопрос)/iu
const correction = /(?:поправка|отменя(?:ем|ю)|передумал|переиграем|вс[её]-таки вместо|меняем решение)/iu
const smallTalk = /(?:слыш(?:но|ите)|видно экран|проверка связи)/iu

function words(text) {
  const tokens = text.toLowerCase().replaceAll("ё", "е").match(/[\p{L}\p{N}]+/gu) || []
  // A short prefix also matches common inflected endings in Russian.
  return new Set(tokens.filter(t => (t.length > 2 || /^\d+$/.test(t)) && !stopWords.has(t))
    .map(t => t.length > 5 ? t.slice(0, 5) : t))
}

function overlaps(left, right) {
  for (const token of left) if (right.has(token)) return true
  return false
}

function note(parts) {
  const evidence = [...new Map(parts.map(s => [s.turn.id, s.turn])).values()]
  return {
    text: parts.map(s => `${s.turn.speakerId}: «${s.text}»`).join(" "),
    turnIds: evidence.map(t => t.id),
    evidence,
  }
}

export function acceptsProposal(text) {
  const match = acceptance.exec(text)
  if (!match || qualified.test(text) || reservation.test(text) || text.trimEnd().endsWith("?")) return false
  // Reported, hypothetical and quoted agreements do not settle the speakers' own discussion.
  const lead = text.slice(0, match.index + match[0].search(/\p{L}/u))
  if (/(?:^|\s)(?:будто|якобы|что\s+(?:он[аи]?|ему|ей|им))\s+(?:(?:уже|все|это)\s+)*$/iu.test(lead)) return false
  if (/(?:^|\s)(?:не\s+(?:думаю|уверен[аы]?)|сомневаюсь)[,\s]+что\s+(?:(?:я|мы|нам|это|мне)\s+)*$/iu.test(lead)) return false
  if (/(?:^|\s)(?:сказал[аи]?|говорил[аи]?|утверждал[аи]?)[,\s]+что\s*$/iu.test(lead)) return false
  if (/(?:^|\s)(?:они|коллеги|заказчики|партн[её]ры)\s+(?:(?:уже|вчера|раньше)\s+)*$/iu.test(lead)) return false
  return true
}

function highlights(sentences) {
  const pool = sentences.filter(s => s.terms.size && !smallTalk.test(s.text))
  const frequency = new Map()
  for (const s of pool) for (const w of s.terms) frequency.set(w, 1 + (frequency.get(w) || 0))
  const picked = []
  const covered = new Set()
  const speakers = new Set()
  // A short counterproposal can consist of a negation and just one content word.
  const representsSpeaker = s => s.terms.size >= 2 || /(?:^|\s)не\s+[а-яё]+/iu.test(s.text) ||
    /\d/u.test(s.text)
  const limit = Math.min(4, Math.max(2, Math.ceil(pool.length / 4)))
  while (picked.length < Math.min(limit, pool.length)) {
    const missing = new Set(pool.filter(s => representsSpeaker(s) && !speakers.has(s.turn.speakerId))
      .map(s => s.turn.speakerId))
    const reserve = missing.size > 0 && limit - picked.length <= missing.size
    let best
    let bestScore = -Infinity
    for (const s of pool) {
      if (picked.includes(s)) continue
      if (reserve && (!missing.has(s.turn.speakerId) || !representsSpeaker(s))) continue
      let score = 0
      for (const w of s.terms) score += Math.log1p(frequency.get(w)) * (covered.has(w) ? 0.15 : 1)
      score /= Math.sqrt(s.terms.size)
      if (!speakers.has(s.turn.speakerId)) score *= 1.25
      if (score > bestScore) { best = s; bestScore = score }
    }
    picked.push(best)
    speakers.add(best.turn.speakerId)
    for (const w of best.terms) covered.add(w)
  }
  return picked.sort((a, b) => a.index - b.index).map(s => note([s]))
}

export function extractSummary(turns, revision) {
  const sentences = []
  const segmenter = new Intl.Segmenter("ru", { granularity: "sentence" })
  for (const source of turns) {
    const turn = { ...source }
    for (const { segment } of segmenter.segment(turn.text)) {
      // ASR can return an answer and then a change of subject without punctuation.
      const clauses = segment.trim().split(/\s+(?=(?:а\s+)?по\s+[а-яё-]+(?:\s+[а-яё-]+)?\s+(?:давайте|надо|нужно|пока|решим|верн[её]мся|обсудим)\s)/iu)
      for (const text of clauses) {
        if (text) sentences.push({ text, turn, index: sentences.length, terms: words(text) })
      }
    }
  }
  const decisions = []
  const open = []
  for (const [i, s] of sentences.entries()) {
    const previous = sentences[i - 1]
    const next = sentences[i + 1]
    // Dictation may place a full stop between an acceptance and its qualification.
    const qualificationFollows = next?.turn.speakerId === s.turn.speakerId &&
      /^[\s—–-]*(?:но|однако|разве что|при условии|только при|за исключением)(?=[\s,.!?]|$)/iu.test(next.text)
    if (acceptsProposal(s.text) && previous && previous.turn.speakerId !== s.turn.speakerId &&
        !qualificationFollows && !smallTalk.test(previous.text) && !smallTalk.test(s.text)) {
      const topic = new Set([...previous.terms, ...s.terms])
      const superseded = sentences.slice(i + 1).some(t => correction.test(t.text) &&
        (t.index === i + 1 || overlaps(topic, t.terms)))
      if (!superseded) decisions.push(note([previous, s]))
    }
    if (s.text.endsWith("?") && (!next || pending.test(next.text))) {
      const answeredLater = sentences.slice(i + 2).some(t =>
        t.turn.speakerId !== s.turn.speakerId && overlaps(s.terms, t.terms) &&
        !pending.test(t.text) && !t.text.endsWith("?"))
      if (!answeredLater) open.push(note(next ? [s, next] : [s]))
    } else if (pending.test(s.text) && !previous?.text.endsWith("?")) {
      const refersBack = /^(?:пока не знаю|надо уточнить|нужно уточнить|обсудим позже|верн[её]мся к этому)[.!…]?$/iu.test(s.text)
      const context = previous && previous.turn.speakerId !== s.turn.speakerId &&
        (refersBack || overlaps(previous.terms, s.terms)) ? [previous, s] : [s]
      const topic = new Set(context.flatMap(t => [...t.terms]))
      if (!sentences.slice(i + 1).some(t => acceptsProposal(t.text) && overlaps(topic, t.terms))) open.push(note(context))
    }
  }
  return { revision, summary: highlights(sentences), decisions, open }
}
