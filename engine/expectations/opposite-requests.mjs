// A verbless object is common in a short reply to a request. Match the same
// imperative verb, so a negation about a different action cannot qualify.
const imperative = /^(?:[а-яё]{2,}(?:йте|йся|йтесь|ай|яй|уй)|[а-яё]{2,}ите)$/iu
const introduction = /^(?:[—–-]\s*)?(?:(?:[Нн]у|[Дд]авайте|[Дд]авай|[Пп]ожалуйста)[,\s]+)*(?:[\p{Lu}][\p{L}-]+,\s*)?(?:[Пп]ожалуйста[,\s]+)?$/u
const indirect = /(?:^|[^\p{L}])(?:если|ли|когда|цитирую|сказал[аи]?|сказали|написал[аи]?|говорит|спросил[аи]?|будто|якобы|допустим|например)(?=$|[^\p{L}])/iu

export function oppositeRequests(turns) {
  const cards = []
  for (let i = 1; i < turns.length; i++) {
    const first = turns[i - 1], second = turns[i]
    if (first.speakerId === second.speakerId || first.splitNegation || second.splitNegation) continue
    // No target or time modifier in the reply: it can only echo the request.
    const reply = second.text.trim().match(/^(?:[—–-]\s*)?(?:(нет|да)[,!.]\s*)?(не\s+)?([а-яё]+)[.!…]*$/iu)
    if (!reply || !imperative.test(reply[3])) continue
    const verb = reply[3].toLocaleLowerCase("ru")
    const sentences = first.text.split(/(?<=[.!?…])\s+/u)
    const request = sentences.at(-1).trim()
    if (/[?«»"“”]/u.test(first.text) || indirect.test(request)) continue
    const matches = [...request.matchAll(new RegExp("(?<![\\p{L}])(?:(не)\\s+)?(" + verb + ")(?![\\p{L}])", "giu"))]
    if (matches.length !== 1) continue
    const [action] = matches
    if (Boolean(action[1]) === Boolean(reply[2]) || !introduction.test(request.slice(0, action.index))) continue
    cards.push({topic: "результат", turnIds: [first.id, second.id], evidence: [first, second],
      explanation: first.speakerId + " — «" + request + "», " + second.speakerId + " — «" + second.text.trim() + "».",
      problem: "Один участник просит выполнить действие, другой возражает.",
      question: "Как в итоге поступить?"})
  }
  return cards
}
