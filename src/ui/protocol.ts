import { dialogueForReview, isOpenQuestion } from "../meeting/dialogue"
import type { Message, Question } from "../meeting/dialogue"
import { analyzeExample } from "../meeting/examples"
import { analyzeHearingLocally, hearingSummaryVersion } from "../meeting/hearing-review"
import { findHearingDisagreements, mergeHearingFindings, readHearingServer } from "../meeting/hearing-analysis"
import type { TranscriptionConnection } from "../meeting/transcription"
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
  read: () => ProtocolData,
  answer: (question: Question) => void,
  saveRecap: (text: string) => void,
  saveQuestions: (questions: Question[]) => boolean,
) {
  const back = () => Router.pop()
  const generated = signal("")
  const pending = signal(false)
  const checking = signal(false)
  const analysisStatus = signal("")
  const analysisServer = signal<TranscriptionConnection | null>(null)
  const exampleRecap = computed(() => analyzeExample(dialogueForReview(read().messages), 1)?.summary)
  let started = false

  async function runAnalysis() {
    const connection = analysisServer.value
    if (!connection || checking.value) return
    const snapshot = read().messages
    checking.value = true
    analysisStatus.value = ""
    try {
      const findings = await findHearingDisagreements(connection, snapshot)
      const current = read()
      if (current.messages !== snapshot) {
        analysisStatus.value = "Диалог изменился. Запустите разбор снова."
        return
      }
      let sequence = current.questions.length
      const registered = new Set(current.questions.map(question => question.id))
      const questions = mergeHearingFindings(current.questions, findings, () => {
        let id = "analysis-" + (++sequence)
        while (registered.has(id)) id = "analysis-" + (++sequence)
        registered.add(id)
        return id
      })
      const added = questions.length - current.questions.length
      if (added && !saveQuestions(questions)) {
        analysisStatus.value = "Не удалось сохранить результаты разбора."
        return
      }
      analysisStatus.value = added ? "Добавлено вопросов: " + added : "Новых несостыковок нет."
    } catch (cause) {
      analysisStatus.value = cause instanceof Error ? cause.message : "Не удалось выполнить разбор."
    } finally {
      checking.value = false
    }
  }
  const summary = computed(() => {
    const data = read()
    if (data.summary && (data.summaryVersion === hearingSummaryVersion || data.summaryVersion === modelRecapVersion)) {
      return data.summary
    }
    return data.messages.length ? analyzeHearingLocally(dialogueForReview(data.messages), 1).summary : ""
  })
  return page([
    heading("Краткий протокол", 33),
    UIColumn(() => pending.value ? [caption("Готовим пересказ всего диалога…")] : []),
    UIColumn(() => {
      const recap = exampleRecap.value || generated.value ||
        (read().summaryVersion === modelRecapVersion ? summary.value : "")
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
    UIColumn(() => analysisServer.value && read().messages.length > 1 ? [
      smallButton(() => checking.value ? "Ищем несостыковки…" : "Найти несостыковки",
        () => { void runAnalysis() }).style({ alignSelf: "flex-start" }).named("find-hearing-disagreements"),
      analysisStatus.value ? caption(analysisStatus.value) : null,
    ] : []).style({ gap: 5 }),
    UIColumn(() => {
      const questions = read().questions.filter(isOpenQuestion)
      return questions.length ? questions.map(question => questionCard(
        question, () => openSources(read, question), () => answer(question),
        { sourceName: "protocol-question-source", editName: "protocol-answer" },
      )) : [caption("Открытых вопросов нет.")]
    }).style({ gap: 10 }),
  ], back).onOpen(() => {
    void readHearingServer().then(connection => { analysisServer.value = connection })
    const data = read()
    if (started || !data.messages.length || exampleRecap.value || data.summaryVersion === modelRecapVersion) return
    started = true
    pending.value = true
    void summarizeWithModel(data.messages).then(text => {
      if (!text || read().messages !== data.messages) return
      generated.value = text
      saveRecap(text)
    }).finally(() => { pending.value = false })
  })
}
