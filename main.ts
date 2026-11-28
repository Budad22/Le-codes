import { analyzeExample, examples } from "./src/meeting/examples"
import { dialogueFromAudio, isOpenQuestion } from "./src/meeting/dialogue"
import type { Message, Question, Speaker } from "./src/meeting/dialogue"
import type { Analysis, MeetingProcessing } from "./src/contracts/meeting-engine"
import { analyzeDisagreements } from "./src/meeting/disagreements"
import type { Entry } from "./src/meeting/history"
import { audioInput } from "./src/ui/audio-input"
import { meetingTabs, messageSelection, openAnswer, smallButton, speakerName, timeline } from "./src/ui/dialogue"
import { analysisConnection, openDisagreementSettings, whenAnalysisConnectionLoaded } from "./src/ui/disagreement-settings"
import { chooseFolders, folderLabels, journalSections, saveMeeting } from "./src/ui/journal"
import { action, caption, demoRow, field, frame, heading, homeIntro, ink, page } from "./src/ui/notebook"

let sequence = 0

function compose(initial?: Entry, processing?: MeetingProcessing, sourceFolder?: string) {
  const messages = signal<Message[]>(initial?.messages ?? [])
  const questions = signal<Question[]>(initial?.questions ?? [])
  const names = signal<[string, string]>(initial?.speakers ?? ["", ""])
  const speaker = signal<Speaker>(0)
  const folders = signal(initial?.folders ?? (sourceFolder ? [sourceFolder] : []))
  const feedback = signal("")
  const title = signal(initial?.title ?? "")
  const date = new Date()
  const dateLabel = initial?.date ?? [
    String(date.getDate()).padStart(2, "0"), String(date.getMonth() + 1).padStart(2, "0"), date.getFullYear(),
  ].join(".")
  const id = initial?.id ?? date.getTime() + "-" + (++sequence)
  const nextId = () => "turn-" + Date.now() + "-" + (++sequence)
  let summary = initial?.summary ?? ""
  let revision = initial?.revision ?? 1
  let closed = false
  let pending = false
  let returnFromAudio: (() => boolean) | undefined
  const saveFailed = signal(false)

  function store(draft = { messages: messages.value, summary, revision }, savedQuestions = questions.value) {
    if (!draft.messages.length) return
    const entry: Entry = {
      id, date: dateLabel, title: title.value || "Встреча от " + dateLabel,
      ...draft, questions: savedQuestions, speakers: names.value, folders: folders.value,
    }
    saveMeeting(entry)
    saveFailed.value = false
  }

  function persist() {
    try {
      store()
      return true
    } catch {
      saveFailed.value = true
      return false
    }
  }

  function append(items: Omit<Message, "id">[]) {
    if (!items.length) return
    messages.value = [...messages.value, ...items.map(item => ({ ...item, id: nextId() }))]
    revision++
    summary = ""
    feedback.value = ""
    persist()
  }

  const audio = audioInput(turns => {
    const next = [...messages.value, ...dialogueFromAudio(turns).map(item => ({ ...item, id: nextId() }))]
    try { store({ messages: next, summary: "", revision: revision + 1 }) }
    catch { throw new Error("save_failed") }
    messages.value = next
    revision++
    summary = ""
    feedback.value = ""
    const leaveAudio = returnFromAudio
    const recordedRevision = revision
    if (leaveAudio) void whenAnalysisConnectionLoaded().then(connection => {
      if (!connection) return
      // The audio screen releases its busy state after this transcript callback returns.
      setTimeout(() => {
        if (!closed && revision === recordedRevision && returnFromAudio === leaveAudio && leaveAudio()) {
          void review(true)
        }
      }, 0)
    })
  }, processing ? (file, active) => processing.transcribeFile(file, active) : undefined)

  const input = UIInput().style({
    height: 44, px: 12, flexBasis: 0, flexGrow: 1, enterKey: "send",
    borderRadius: 12, border: "1px solid " + ink.fieldBorder, bgColor: ink.surface,
    placeholder: "Реплика", placeholderColor: ink.textMuted, fontSize: 16,
    $focused: { borderColor: ink.accent },
  }).onFocus(() => chat.revealComposer()).onBlur(() => chat.cancelReveal()).onSubmit(value => {
    send(value)
    if (device.platform === "desktop" || device.platform === "web") {
      setTimeout(() => { if (!closed && !selection.isActive()) input.focus() }, 0)
    }
  }).named("chat-input")

  function send(value = input.value) {
    const text = value.trim()
    if (!text) return
    append([{ speaker: speaker.value, text }])
    input.value = ""
    setTimeout(chat.scrollToEnd, 0)
  }

  const selection = messageSelection(() => messages.value, (text, turnIds) => {
    questions.value = [...questions.value, { id: nextId(), text, turnIds }]
    feedback.value = ""
    persist()
  }, () => input.blur())

  function editMessage(message: Message) {
    const edit = field("Реплика")
    const manual = questions.value.find(question => !question.suggested
      && question.turnIds.length === 1 && question.turnIds[0] === message.id)
    const question = field("Вопрос", "Что уточнить?", true)
    const selected = signal(message.speaker)
    edit.input.value = message.text
    question.input.value = manual?.text ?? ""
    edit.input.named("edit-message-text")
    question.input.named("edit-message-question")
    Router.push(page([
      heading("Реплика"),
      UIRow(...([0, 1] as const).map(index => smallButton(
        speakerName(index, names.value), () => { selected.value = index }, () => selected.value === index,
      ).named("assign-speaker-" + index))).style({ gap: 6, flexWrap: "wrap" }),
      edit.node,
      question.node,
      action("Готово", () => {
        const text = edit.input.value.trim()
        if (!text) return
        if (text !== message.text || selected.value !== message.speaker) {
          messages.value = messages.value.map(item => item.id === message.id
            ? { ...item, text, speaker: selected.value } : item)
          revision++
          summary = ""
          questions.value = questions.value.flatMap(item => {
            if (!item.turnIds.includes(message.id)) return [item]
            if (item.suggested && !item.note && !item.agreement && !item.answer) return []
            return [{ ...item, suggested: false, askTurnIds: undefined, resolved: false, agreement: item.agreement
              ? { ...item.agreement, confirmed: [false, false] as [boolean, boolean] } : undefined }]
          })
        }
        const value = question.input.value.trim()
        if (value !== (manual?.text ?? "")) {
          questions.value = questions.value.filter(item => item.id !== manual?.id)
          if (value) questions.value = [...questions.value, {
            id: manual?.id ?? nextId(), text: value, turnIds: [message.id], note: manual?.note,
          }]
        }
        persist()
        edit.input.blur()
        question.input.blur()
        Router.pop()
      }).named("save-message"),
    ], () => Router.pop()))
  }

  function apply(analysis: Analysis, preserveSummary = false) {
    const ids = new Set(messages.value.map(item => item.id))
    const previous = questions.value
    const kept = previous.filter(question => !question.suggested)
    const seen = new Set<string>()
    const generated = analysis.questions.flatMap(question => {
      if (!Array.isArray(question?.turnIds) || question.turnIds.length !== 2
        || question.turnIds[0] === question.turnIds[1] || !question.turnIds.every(id => ids.has(id))
        || typeof question.question !== "string" || !question.question.trim()) return []
      const text = question.question.trim()
      const key = JSON.stringify([question.turnIds, text])
      if (seen.has(key)) return []
      seen.add(key)
      const existing = previous.find(item => item.text === text
        && item.turnIds.length === 2 && item.turnIds.every((id, index) => id === question.turnIds[index]))
      if (existing) return kept.includes(existing) ? [] : [existing]
      return [{ id: nextId(), text, turnIds: [...question.turnIds],
        askTurnIds: question.askTurnIds ? [...question.askTurnIds] : undefined, suggested: true }]
    })
    const answered = previous.filter(item => item.suggested && (item.note || item.agreement || item.answer)
      && !generated.includes(item))
    questions.value = [...kept, ...generated, ...answered]
    if (!preserveSummary) summary = analysis.summary
    persist()
  }

  async function review(automatic = false) {
    if (pending || closed) return
    if (!automatic) send()
    const snapshot = messages.value
    if (!snapshot.length) { feedback.value = "Добавьте реплику."; return }
    const currentRevision = revision
    const source = snapshot.map(({ id, text, speaker: slot, startMs, endMs }) => ({
      id, text, startMs, endMs, speakerId: slot === null ? undefined : String(slot),
    }))
    const demo = analyzeExample(source, currentRevision)
    if (demo) {
      apply(demo)
      feedback.value = demo.questions.length ? "" : "Вопросов нет."
      return
    }
    pending = true
    try {
      const connection = await whenAnalysisConnectionLoaded()
      if (closed || revision !== currentRevision) return
      if (!connection && !processing) {
        if (!automatic) openDisagreementSettings(() => { void review() })
        return
      }
      feedback.value = "Ищем расхождения…"
      if (!connection && !(await processing?.prepare())?.analysis) throw new Error("Разбор недоступен.")
      if (closed || revision !== currentRevision) return
      const result = connection
        ? await analyzeDisagreements(connection, source, currentRevision)
        : await processing!.analyze(source, currentRevision)
      if (closed || revision !== currentRevision || (connection && analysisConnection.value !== connection)) return
      const ids = new Set(source.map(turn => turn.id))
      if (result.revision !== currentRevision || typeof result.summary !== "string"
        || !Array.isArray(result.summaryTurnIds) || !result.summaryTurnIds.every(id => ids.has(id))
        || !Array.isArray(result.questions)) throw new Error("Сервер вернул неверный результат.")
      apply(result, Boolean(connection))
      feedback.value = result.questions.length ? "" : "Расхождений не найдено."
      if (connection && result.questions.length) tabs.show()
    } catch (cause) {
      if (!closed && revision === currentRevision) {
        feedback.value = cause instanceof Error ? cause.message : "Разбор недоступен."
      }
    } finally {
      pending = false
    }
  }

  function editNames() {
    const fields = [field("Участник 1", "Имя", true), field("Участник 2", "Имя", true)] as const
    fields.forEach(item => item.input.style({ maxLength: 32 }))
    fields[0].input.value = names.value[0]
    fields[1].input.value = names.value[1]
    Router.push(page([
      heading("Участники"),
      fields[0].node,
      fields[1].node,
      action("Готово", () => {
        names.value = [fields[0].input.value.trim(), fields[1].input.value.trim()]
        persist()
        fields.forEach(item => item.input.blur())
        Router.pop()
      }),
    ], () => Router.pop()))
  }

  function openAudio() {
    audio.suspend()
    const leave = () => {
      if (!audio.leave()) return false
      returnFromAudio = undefined
      Router.pop()
      setTimeout(chat.scrollToEnd, 0)
      return true
    }
    returnFromAudio = leave
    const back = () => {
      if (!leave()) toast("Остановите или отмените текущую операцию.")
    }
    Router.push(page([
      heading("Аудио"),
      audio.createView(),
      action("К диалогу", back).named("audio-to-turns"),
    ], back))
  }

  function loadExample(index: number) {
    if (messages.value.length || input.value.trim()) return
    const example = examples[index]
    title.value = example.title
    messages.value = example.lines.map(([slot, text], i) => ({
      id: "example-" + index + "-" + i, speaker: slot, text,
    }))
    revision++
    void review()
    Router.pop()
  }

  function showExamples() {
    Router.push(page([
      heading("Примеры"),
      ...examples.map((example, index) =>
        demoRow(example.title, () => loadExample(index)).named("example-" + index)),
    ], () => Router.pop()))
  }

  const evidence = () => ({ messages: messages.value, speakers: names.value })
  function answer(question: Question) {
    openAnswer(question, updated => {
      if (!questions.value.some(item => item.id === updated.id)) throw new Error("Вопрос изменился.")
      const next = questions.value.map(item => item.id === updated.id ? updated : item)
      store(undefined, next)
      questions.value = next
    }, {
      evidence: evidence(),
      onResolved: question.askTurnIds && isOpenQuestion(question) ? () => {
        const next = questions.value.find(item => item.askTurnIds && isOpenQuestion(item))
        if (next) answer(next)
        else tabs.show(false)
      } : undefined,
    })
  }
  const chat = timeline(() => ({ messages: messages.value, questions: questions.value, speakers: names.value }),
    { editMessage, editQuestion: answer, follow: true, selection })
  const tabs = meetingTabs(() => questions.value, chat.jump, answer, () => input.blur(), evidence)

  function back() {
    if (selection.isActive()) { selection.clear(); return }
    if (tabs.visible()) { tabs.close(); return }
    if (saveFailed.value && !persist()) return
    closed = true
    input.blur()
    audio.close()
    Router.pop()
  }

  const topAction = { flexGrow: 1, px: 4 } as const

  return frame(UIColumn(
    UIRow(
      UIColumn(
        UIText(initial ? "Правка встречи" : "Новая встреча").style({ fontSize: 21, fontWeight: 600 }),
        UIText(() => folderLabels(folders.value)).style({ fontSize: 13, color: ink.textMuted, lineClamp: 1 }),
      ).style({ gap: 3, flexGrow: 1, flexBasis: 0 }),
    ).style({ px: 16, pt: 10, pb: 5, gap: 6, alignItems: "center" }),
    tabs.bar.style({ display: () => selection.isActive() ? "none" : "flex" }),
    UIRow(
      smallButton("Аудио", openAudio).style(topAction).named("open-audio-input"),
      audio.canDictate ? smallButton(() => audio.listening() ? "Стоп" : "Слушать", audio.toggleLive)
        .style(topAction) : null,
      smallButton("Разбор", () => { void review() }).style(topAction).named("open-review"),
      selection.button.style(topAction),
      smallButton("Ещё", () => Router.push(page([
        heading("Встреча"),
        demoRow("Участники", editNames),
        demoRow("Сервер разбора", () => openDisagreementSettings()).named("analysis-settings"),
        demoRow("Папки", () => chooseFolders(value => {
          folders.value = value
          persist()
        }, folders.value)),
      ], () => Router.pop()))).style(topAction).named("meeting-options"),
    ).style({ px: 16, gap: 4, flexWrap: "wrap",
      display: () => selection.isActive() || tabs.visible() ? "none" : "flex" }),
    selection.toolbar,
    UIColumn(() => messages.value.length ? [] : [
      smallButton("Открыть пример", showExamples).named("open-examples"),
    ]).style({ px: 16, pt: 7, alignItems: "flex-start",
      display: () => tabs.visible() ? "none" : "flex" }),
    tabs.body,
    chat.node.style({ display: () => tabs.visible() ? "none" : "flex" }),
    UIColumn(() => {
      const status = feedback.value || audio.liveStatus()
      return status ? [caption(status)] : []
    }).style({ px: 16 }),
    UIColumn(() => saveFailed.value ? [
      caption("Не удалось сохранить встречу."),
      smallButton("Повторить", () => { persist() }).style({ alignSelf: "flex-start" }),
    ] : []).style({ px: 16, gap: 4 }),
    UIColumn(
      UIRow(
        ...([0, 1] as const).map(index => smallButton(() => speakerName(index, names.value),
          () => { speaker.value = index }, () => speaker.value === index).named("speaker-" + index)),
      ).style({ gap: 4, flexWrap: "wrap" }),
      UIRow(input, smallButton("Отправить", () => send(), () => true).named("send-message"))
        .style({ gap: 6, alignItems: "flex-end" }),
    ).style({ px: 12, pt: 6, pb: "comfort-bottom", gap: 5, borderTop: "1px solid " + ink.border,
      display: () => selection.isActive() || tabs.visible() ? "none" : "flex" }),
  ).style({ flexGrow: 1, flexShrink: 1 }), back)
}

function startApp(processing?: MeetingProcessing) {
  Router.init(page([
    homeIntro(),
    action("Новая встреча", () => Router.push(compose(undefined, processing))).named("new-meeting"),
    ...journalSections(entry => Router.push(compose(entry, processing)),
      folder => Router.push(compose(undefined, processing, folder))),
  ]))
}

startApp()
