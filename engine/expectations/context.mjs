// Keep original turn references through bounded local-model calls.
const maxChars = 4900
const coreChars = 2850
const stop = new Set("котор будет очень этот тогда прост потом сказа значи говор сейча нужно вчера давай хочу".split(" "))

function terms(text) {
  const parts = text.toLowerCase().replaceAll("ё", "е").match(/[\p{L}\p{N}]+/gu) || []
  return new Set(parts.filter(w => w.length >= 4 || /^\d+$/.test(w))
    .map(w => w.slice(0, 5)).filter(w => !stop.has(w)))
}

function parts(turn) {
  const texts = []
  let rest = turn.text
  while (rest.length > 1050) {
    const cuts = [...rest.slice(0, 1050).matchAll(/[.!?…]\s+|\s+/gu)]
    const cut = cuts.length ? cuts[cuts.length - 1].index + cuts[cuts.length - 1][0].length : 1050
    texts.push(rest.slice(0, cut)); rest = rest.slice(cut)
  }
  if (rest) texts.push(rest)
  return texts.filter(t => t.trim())
}

export function meetingContexts(original, { compact = false } = {}) {
  const length = t => 12 + t.speakerId.length + t.text.length
  if ((!compact || original.length <= 8) && original.reduce((n, t) => n + length(t), 0) <= maxChars) return null
  const units = original.flatMap(turn => parts(turn).map(text => ({
    ...turn, text, original: turn, terms: terms(text),
  }))).map((unit, i) => ({ ...unit, id: i }))
  const frequency = new Map()
  for (const unit of units) for (const w of unit.terms) frequency.set(w, (frequency.get(w) || 0) + 1)

  function select(required, adjacent, pool, query, limit = Infinity, budget = maxChars) {
    const selected = new Set(required)
    let used = required.reduce((n, i) => n + length(units[i]), 0)
    function add(i) {
      if (!units[i] || selected.has(i) || selected.size >= limit || used + length(units[i]) > budget) return
      selected.add(i); used += length(units[i])
    }
    for (const i of adjacent) add(i)
    const ranked = pool.map(i => {
      let score = 0
      for (const w of units[i].terms) if (query.has(w)) score += Math.log1p(units.length / frequency.get(w))
      return [i, score / Math.sqrt(1 + units[i].terms.size)]
    }).filter(([, score]) => score > 0).sort((a, b) => b[1] - a[1] || b[0] - a[0])
    for (const [i] of ranked) { add(i); add(i + 1) }
    return [...selected].sort((a, b) => a - b).map(i => units[i])
  }
  const windows = []
  for (let start = 0; start < units.length;) {
    const core = [start]
    let n = length(units[start])
    let end = start + 1
    while (end < units.length && (!compact || core.length < 4) && n + length(units[end]) <= coreChars) {
      core.push(end); n += length(units[end++])
    }
    windows.push(select(core, [start - 1, start - 2, end], units.slice(0, start).map(t => t.id),
      new Set(core.flatMap(i => [...units[i].terms])), compact ? 9 : Infinity))
    start = end
  }
  return {
    windows,
    verification(card, compactPair = false) {
      const [a, b] = card.turnIds
      const query = terms(card.explanation + " " + card.question + " " + units[a].text + " " + units[b].text)
      if (compactPair) return select([a, b], [a - 1, b + 1, a + 1, b - 1], [], query, 6, 900)
      return select([a, b], [b + 1, b + 2, a - 1, a + 1, units.length - 1, units.length - 2],
        units.map(t => t.id), query)
    },
  }
}
