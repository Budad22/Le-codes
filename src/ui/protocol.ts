import { dialogueForReview, isOpenQuestion } from "../meeting/dialogue"
import type { Message, Question } from "../meeting/dialogue"
import type { SummaryPoint } from "../contracts/meeting-engine"
import { analyzeExample } from "../meeting/examples"
import { analyzeHearingLocally, linkedHearingQuestions, hearingSummaryVersion } from "../meeting/hearing-review"
import { findHearingDisagreements, mergeHearingFindings, readHearingServer } from "../meeting/hearing-analysis"
import type { HearingFinding } from "../meeting/hearing-analysis"
import { modelRecapVersion, reviewWithModel } from "../meeting/recap"
import { isAnsweredSuggestion } from "../meeting/later-answer"
import { deviceInference } from "../meeting/device-inference"
import type { ModelReview } from "../meeting/recap"
import { questionCard, smallButton, timeline } from "./dialogue"
import { writingStatus } from "./writing-status"
import { caption, frame, heading, ink, page, readingText, sectionTitle } from "./notebook"

type ProtocolData = {
  summary: string
  summaryPoints?: readonly SummaryPoint[]
  summaryVersion?: number
  analysisOrigin?: string
  messages: Message[]
  questions: Question[]
  speakers?: [string, string]
}

function sameSources(left: readonly string[], right: readonly string[]) {
  return left.length === right.length && left.every(id => right.includes(id))
}

function openSources(read: () => ProtocolData, source: Question | SummaryPoint) {
  const question: Question = { id: "id" in source ? source.id : "summary-source", text: source.text, turnIds: [...source.turnIds] }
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
    ).style({ px: 16, py: 12, gap: 8, borderBottom: "1px solid " + ink.border,
      $landscape: { py: 5, gap: 4 } }),
    chat.node,
  ).style({ flexGrow: 1, flexShrink: 1 }), back, "К протоколу"))
}

export function protocolScreen(
  read: () => ProtocolData,
  answer: ((question: Question) => void) | undefined,
  saveRecap: (review: ModelReview) => void,
  saveQuestions: (questions: Question[], checkedOrigin?: string) => boolean,
) {
  let closed = false
  let opened = false
  const back = () => {
    closed = true
    engine.release()
    Router.pop()
  }
  const generated = signal<{ messages: Message[]; review: ModelReview } | null>(null)
  const pending = signal(false)
  const localNotice = signal("")
  const progress = signal("")
  const engine = deviceInference(text => { progress.value = text })
  const checking = signal(false)
  const analysisStatus = signal("")
  const exampleRecap = computed(() => analyzeExample(dialogueForReview(read().messages), 1))
  const localRecap = computed(() => analyzeHearingLocally(dialogueForReview(read().messages), 1))
  const linkedQuestions = computed(() => linkedHearingQuestions(dialogueForReview(read().messages)))
  const displayedRecap = computed(() => {
    const data = read()
    if (!data.messages.length) return
    const cached = generated.value
    const ready = exampleRecap.value ?? (cached?.messages === data.messages ? cached.review : undefined)
    if (ready) return ready
    if (data.summaryVersion === modelRecapVersion && data.summary) return data
    if (!localNotice.value) return
    if (data.summaryVersion === hearingSummaryVersion && data.summary && data.summaryPoints?.length) return data
    return localRecap.value
  })

  async function runRecap() {
    const data = read()
    if (closed || pending.value || !data.messages.length || exampleRecap.value ||
      (data.summaryVersion === modelRecapVersion && data.summary) || generated.value?.messages === data.messages) return
    const active = () => !closed && read().messages === data.messages
    const failureNotice = localNotice.value
      ? "Не удалось обновить пересказ. Сохранён вариант с устройства."
      : "Пересказ составлен на устройстве."
    progress.value = ""
    pending.value = true
    try {
      const result = await reviewWithModel(engine, data.messages, active)
      if (!active()) return
      if (result) {
        const local = linkedQuestions.value
        const turns = dialogueForReview(data.messages)
        const modelQuestions = result.questions.filter(model => !isAnsweredSuggestion(turns, model.turnIds, model.question) && !local.some(question =>
          model.turnIds.every(id => question.turnIds.some(source => source === id)) && (
            question.question === model.question ||
            (question.topic === "Сумма" && /сумм|сколько|пополн|цифр/iu.test(model.question)) ||
            (question.topic === "Выбор" && /зака[жз]|поес|выб[еоир]|вариант|предпоч/iu.test(model.question)) ||
            (question.topic === "День" && /день|когда|дат[ауые]|недел/iu.test(model.question))
          )))
        const review = { ...result, questions: [...local, ...modelQuestions] }
        generated.value = { messages: data.messages, review }
        saveRecap(review)
        localNotice.value = ""
      } else localNotice.value = failureNotice
    } catch {
      if (active()) localNotice.value = failureNotice
    } finally {
      pending.value = false
    }
  }

  async function prepareProtocol() {
    if (closed || checking.value || pending.value) return
    const data = read()
    const snapshot = data.messages
    const recap = runRecap()
    if (!answer || snapshot.filter(message => message.text.trim()).length < 2) return recap
    checking.value = true
    analysisStatus.value = ""
    try {
      const connection = await readHearingServer()
      if (closed || read().messages !== snapshot) return
      let remote: HearingFinding[] = []
      let checkedOrigin: string | undefined
      if (connection && connection.origin !== data.analysisOrigin) {
        try {
          const findings = await findHearingDisagreements(connection, snapshot)
          const turns = dialogueForReview(snapshot)
          remote = findings.filter(item => !isAnsweredSuggestion(turns, item.turnIds, item.text))
          checkedOrigin = connection.origin
        } catch (cause) {
          analysisStatus.value = cause instanceof Error ? cause.message : "Не удалось выполнить разбор на сервере."
        }
      }
      // Merge into the questions saved by the recap, whichever request finishes first.
      await recap
      const current = read()
      if (closed || current.messages !== snapshot) return
      let sequence = current.questions.length
      const local = linkedQuestions.value
      const known = [...remote, ...current.questions.filter(question => question.suggested)]
      const findings = [...remote, ...local.flatMap(({ question, turnIds }) =>
        known.some(item => sameSources(item.turnIds, turnIds)) ? [] : [{ text: question, turnIds: [...turnIds] }])]
      const registered = new Set(current.questions.map(question => question.id))
      const questions = mergeHearingFindings(current.questions, findings, () => {
        let id = "analysis-" + (++sequence)
        while (registered.has(id)) id = "analysis-" + (++sequence)
        registered.add(id)
        return id
      })
      if ((checkedOrigin || questions.length !== current.questions.length) && !saveQuestions(questions, checkedOrigin)) {
        analysisStatus.value = "Не удалось сохранить результаты разбора."
      }
    } catch (cause) {
      analysisStatus.value = cause instanceof Error ? cause.message : "Не удалось выполнить разбор."
    } finally {
      checking.value = false
    }
  }
  return page([
    engine.mount(),
    UIColumn(
      heading("Краткий протокол", 33).style({
        fontSize: "clamp(22px, 9.5vw, 33px)", textWrap: "nowrap",
        $landscape: { fontSize: 28, flexGrow: 1 },
      }).named("protocol-title"),
    ).style({ gap: 10, $landscape: { flexDirection: "row", flexWrap: "wrap", alignItems: "center" } }),
    UIColumn(() => analysisStatus.value ? [caption(analysisStatus.value)] : []),
    UIColumn(writingStatus(() => {
      if (!displayedRecap.value && read().messages.length) return progress.value || "Готовим краткий пересказ и ищем несовпадения…"
      return checking.value && !analysisStatus.value ? "Ищем несовпадения…" : ""
    }), UIColumn(() => {
      const review = displayedRecap.value
      if (!review) return read().messages.length ? [] : [caption("Сначала добавьте реплики.")]
      const points = review.summaryPoints
      if (!points?.length) return review.summary.split(/\n+/u).filter(Boolean).map(line => readingText(line))
      return points.map((point, index) => UIColumn(
        point.section && point.section !== points[index - 1]?.section ? sectionTitle(point.section) : null,
        UIButton(readingText(point.text).style({ flexGrow: 1, flexBasis: 0, minWidth: 0 }),
          UIText("›").style({ color: ink.accent, fontSize: 24 }))
          .style({ minHeight: 48, gap: 8, py: 5, alignItems: "center", $pressed: { opacity: 0.72 } })
          .onClick(() => openSources(read, point)).named("protocol-summary-source-" + index),
      ).style({ gap: 4 }))
    }).style({ gap: 13 })).style({
      p: 15, gap: 13, borderRadius: 12, bgColor: ink.surface, border: "1px solid " + ink.border,
      $landscape: { py: 8, gap: 6 },
    }).named("hearing-summary"),
    UIColumn(
      UIText(() => localNotice.value).style({ color: ink.textMuted, fontSize: 14, lineHeight: "1.43em",
        display: () => pending.value ? "none" : "flex" }),
      writingStatus(() => localNotice.value && pending.value ? "Обновляем пересказ…" : ""),
      smallButton("Повторить пересказ", () => { void runRecap() }).style({
        alignSelf: "flex-start", display: () => pending.value || checking.value ? "none" : "flex",
      }).named("retry-hearing-recap"),
    ).style({ gap: 5, display: () => localNotice.value ? "flex" : "none" }),
    sectionTitle("Вопросы для уточнения"),
    UIColumn(() => {
      const questions = read().questions.filter(isOpenQuestion)
      const cards = questions.map(question => questionCard(
        question, () => openSources(read, question), answer ? () => answer(question) : undefined,
        { sourceName: "protocol-question-source", editName: "protocol-answer" },
      ))
      if (cards.length) return cards
      const busy = checking.value || (pending.value && !localNotice.value)
      return busy || analysisStatus.value ? [] : [caption("Открытых вопросов нет.")]
    }).style({ gap: 10 }),
  ], back, { fullWidth: true }).onOpen(() => {
    if (!opened) {
      opened = true
      void prepareProtocol()
    }
  })
}
