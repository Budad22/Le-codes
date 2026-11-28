import { isOpenQuestion } from "../meeting/dialogue"
import type { Message, Question } from "../meeting/dialogue"
import { questionCard, smallButton, timeline } from "./dialogue"
import { caption, frame, heading, ink, page, readingText, sectionTitle } from "./notebook"

type ProtocolData = {
  summary: string
  messages: Message[]
  questions: Question[]
  speakers?: [string, string]
}

function openSources(read: () => ProtocolData, question: Question) {
  const ids = question.turnIds.filter(id => read().messages.some(message => message.id === id))
  if (!ids.length) return
  const current = signal(ids[0])
  const chat = timeline(read, { startAt: { ...question, turnIds: ids } })
  const back = () => Router.pop()
  Router.push(frame(UIColumn(
    UIColumn(
      heading("Исходные реплики", 30),
      readingText(question.text),
      ids.length > 1 ? UIRow(...ids.map((id, index) => smallButton("Реплика " + (index + 1), () => {
        current.value = id
        chat.jump({ ...question, turnIds: [id, ...ids.filter(other => other !== id)] })
      }, () => current.value === id).named("source-turn-" + (index + 1))))
        .style({ gap: 6, flexWrap: "wrap" }) : null,
    ).style({ px: 16, py: 12, gap: 8, borderBottom: "1px solid " + ink.border }),
    chat.node,
  ).style({ flexGrow: 1, flexShrink: 1 }), back, "К протоколу"))
}

export function protocolScreen(read: () => ProtocolData, answer: (question: Question) => void) {
  const back = () => Router.pop()
  return page([
    heading("Краткий протокол", 33),
    caption("Черновик по расшифровке."),
    UIColumn(() => {
      const summary = read().summary
      return summary ? summary.split(/\n{2,}/u).map(line => readingText(line)) : [caption("Сначала добавьте реплики.")]
    }).style({ p: 15, gap: 10, borderRadius: 12, bgColor: ink.surface, border: "1px solid " + ink.border }),
    sectionTitle("Вопросы для уточнения"),
    UIColumn(() => {
      const questions = read().questions.filter(isOpenQuestion)
      return questions.length ? questions.map(question => questionCard(
        question, () => openSources(read, question), () => answer(question),
        { sourceName: "protocol-question-source", editName: "protocol-answer" },
      )) : [caption("Открытых вопросов нет.")]
    }).style({ gap: 10 }),
  ], back)
}
