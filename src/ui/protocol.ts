import { dialogueForReview, isOpenQuestion } from "../meeting/dialogue"
import type { Message, Question } from "../meeting/dialogue"
import { analyzeExample } from "../meeting/examples"
import { analyzeHearingLocally, hearingSummaryVersion } from "../meeting/hearing-review"
import { modelRecapVersion, summarizeWithModel } from "../meeting/recap"
import { questionCard, smallButton, timeline } from "./dialogue"
import { caption, frame, heading, ink, page, readingText, sectionTitle } from "./notebook"

type ProtocolData = {
  summary: string
  summaryVersion?: number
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

export function protocolScreen(
  read: () => ProtocolData, answer: (question: Question) => void, saveRecap?: (text: string) => void,
) {
  const back = () => Router.pop()
  const generated = signal("")
  const pending = signal(false)
  let started = false
  const summary = computed(() => {
    const data = read()
    if (!data.summary || data.summaryVersion === hearingSummaryVersion || data.summaryVersion === modelRecapVersion) {
      return data.summary
    }
    const turns = dialogueForReview(data.messages)
    return (analyzeExample(turns, 1) ?? analyzeHearingLocally(turns, 1)).summary
  })
  return page([
    heading("Краткий протокол", 33),
    UIColumn(() => pending.value ? [caption("Готовим пересказ всего диалога…")] : []),
    UIColumn(() => {
      const recap = generated.value || (read().summaryVersion === modelRecapVersion ? summary.value : "")
      if (recap) return recap.split(/\n+/u).filter(Boolean).map(line => readingText(line))
      return summary.value ? summary.value.split(/\n{2,}/u).map(block => {
      const [title, ...points] = block.split("\n")
      return points.length ? UIColumn(
        sectionTitle(title),
        ...points.map(point => readingText(point)),
      ).style({ gap: 5 }) : readingText(title)
      }) : [caption("Сначала добавьте реплики.")]
    }).style({
      p: 15, gap: 13, borderRadius: 12, bgColor: ink.surface, border: "1px solid " + ink.border,
    }).named("hearing-summary"),
    sectionTitle("Вопросы для уточнения"),
    UIColumn(() => {
      const questions = read().questions.filter(isOpenQuestion)
      return questions.length ? questions.map(question => questionCard(
        question, () => openSources(read, question), () => answer(question),
        { sourceName: "protocol-question-source", editName: "protocol-answer" },
      )) : [caption("Открытых вопросов нет.")]
    }).style({ gap: 10 }),
  ], back).onOpen(() => {
    const data = read()
    if (started || !data.messages.length || data.summaryVersion === modelRecapVersion) return
    started = true
    pending.value = true
    void summarizeWithModel(data.messages).then(text => {
      if (!text || read().messages !== data.messages) return
      generated.value = text
      saveRecap?.(text)
    }).finally(() => { pending.value = false })
  })
}
