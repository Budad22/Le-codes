import { analyzeExample, exampleRecording, examples } from "./src/meeting/examples"
import { analyzeHearingLocally, hearingSummaryVersion, reconcileReviewQuestions, refreshChatQuestions } from "./src/meeting/hearing-review"
import { protocolScreen } from "./src/ui/protocol"
import { modelRecapVersion } from "./src/meeting/recap"
import type { ModelReview } from "./src/meeting/recap"
import { dialogueForReview, dialogueFromAudio, nextOpenQuestion, removeDialogueMessages, updateDialogueMessage } from "./src/meeting/dialogue"
import type { Message, Question, Speaker } from "./src/meeting/dialogue"
import type { Analysis, MeetingProcessing } from "./src/contracts/meeting-engine"
import type { Entry } from "./src/meeting/history"
import { audioInput } from "./src/ui/audio-input"
import { writingStatus } from "./src/ui/writing-status"
import { openHearingServerSettings } from "./src/ui/analysis-settings"
import { transcriptDraft } from "./src/ui/transcript-draft"
import { meetingTabs, messageSelection, openAnswer, openMessageEditor, smallButton, speakerName, timeline } from "./src/ui/dialogue"
import { chooseFolders, existingFolder, folderLabels, historyWritable, journalSections, saveMeeting } from "./src/ui/journal"
import { action, caption, demoRow, field, frame, heading, homeIntro, ink, landscapeKeyboard, page } from "./src/ui/notebook"

let sequence = 0

function newMeetingIdentity() {
  const now = new Date()
  return {
    id: now.getTime() + "-" + (++sequence),
    date: [String(now.getDate()).padStart(2, "0"), String(now.getMonth() + 1).padStart(2, "0"), now.getFullYear()].join("."),
  }
}

const nextId = () => "turn-" + Date.now() + "-" + (++sequence)

function analyzeMessages(messages: Message[], revision: number) {
  const source = dialogueForReview(messages)
  return analyzeExample(source, revision) ?? analyzeHearingLocally(source, revision)
}

function compose(initial?: Entry, processing?: MeetingProcessing, sourceFolder?: string) {
  const messages = signal<Message[]>(initial?.messages ?? [])
  const questions = signal<Question[]>(initial?.questions ?? [])
  const names = signal<[string, string]>(initial?.speakers ?? ["", ""])
  const speaker = signal<Speaker>(0)
  const folders = signal(initial?.folders ?? (sourceFolder ? [sourceFolder] : []))
  const feedback = signal("")
  const { id, date } = initial ?? newMeetingIdentity()
  let summary = initial?.summary ?? ""
  let summaryPoints = initial?.summaryPoints
  let summaryVersion = initial?.summaryVersion
  let analysisOrigin = initial?.analysisOrigin
  let revision = initial?.revision ?? 1
  let closed = false
  let stored = !!initial
  const audioName = signal(initial?.audioName)
  const exampleAudioId = signal(initial?.exampleAudioId)
  const saveFailed = signal(false)
  let audioScreen: UIScreen | undefined
  let appliedAudio = false

  function store(draft: Pick<Entry, "messages" | "questions" | "summary" | "summaryPoints" | "summaryVersion" | "analysisOrigin" | "revision"> = {
    messages: messages.value, questions: questions.value, summary, summaryPoints, summaryVersion, revision,
  }, force = false) {
    if (!draft.messages.length && !stored && !force) return
    const entry: Entry = {
      id, date, title: initial?.title || "Заседание от " + date,
      ...draft, speakers: names.value, folders: folders.value, audioName: audioName.value,
      exampleAudioId: exampleAudioId.value,
      analysisOrigin: draft.messages === messages.value ? draft.analysisOrigin ?? analysisOrigin : undefined,
    }
    saveMeeting(entry)
    analysisOrigin = entry.analysisOrigin
    stored = true
    saveFailed.value = false
  }

  function persist(force = false) {
    try {
      store(undefined, force)
      return true
    } catch {
      saveFailed.value = true
      return false
    }
  }

  function append(items: Omit<Message, "id">[]) {
    return items.length > 0 && saveTranscript([...messages.value, ...items.map(item => ({ ...item, id: nextId() }))])
  }

  const readProtocol = () => ({ messages: messages.value, questions: questions.value, speakers: names.value,
    summary, summaryPoints, summaryVersion, analysisOrigin })
  function saveModelRecap(review: ModelReview) {
    const next = reconcileReviewQuestions(review, messages.value, questions.value, nextId)
    try { store({ messages: messages.value, questions: next, summary: review.summary,
      summaryPoints: review.summaryPoints, summaryVersion: modelRecapVersion, revision }) }
    catch { toast("Не удалось сохранить протокол."); return }
    summary = review.summary
    summaryPoints = review.summaryPoints
    summaryVersion = modelRecapVersion
    questions.value = next
  }
  function saveQuestions(next: Question[], checkedOrigin?: string) {
    try { store({ messages: messages.value, questions: next, summary, summaryPoints, summaryVersion, revision, analysisOrigin: checkedOrigin }) }
    catch { return false }
    questions.value = next
    return true
  }
  function removeLegacyAudio() {
    const previous = audioName.value
    audioName.value = undefined
    if (!persist()) {
      audioName.value = previous
      return false
    }
    return true
  }
  const audio = audioInput(id, () => persist(true), () => audioName.value, removeLegacyAudio,
    {
      read: () => exampleRecording(exampleAudioId.value),
      detach: () => {
        const previous = exampleAudioId.value
        exampleAudioId.value = undefined
        if (persist()) return true
        exampleAudioId.value = previous
        return false
      },
    },
    turns => {
      if (!appendAudio(dialogueFromAudio(turns))) throw new Error("save_failed")
    }, openTranscriptDraft,
    processing ? (file, active) => processing.transcribeFile(file, active) : undefined)

  function appendAudio(items: readonly Omit<Message, "id">[]) {
    const next = [...messages.value, ...items.map(item => ({ ...item, id: nextId() }))]
    return storeTranscript(next, questions.value)
  }

  function openTranscriptDraft() {
    if (closed || Router.current !== audioScreen || !audio.draft().length) return
    Router.replace(transcriptDraft(audio.draft, () => names.value, audio.updateDraft, () => {
      if (!audio.applyDraft(appendAudio)) return false
      appliedAudio = true
      Router.pop()
      setTimeout(chat.scrollToEnd, 0)
      return true
    }, () => openAudio(true)))
  }

  function saveTranscript(next: Message[], nextQuestions = questions.value) {
    return storeTranscript(next, refreshChatQuestions(next, nextQuestions))
  }

  function storeTranscript(next: Message[], nextQuestions: Question[]) {
    try { store({ messages: next, questions: nextQuestions, summary: "", revision: revision + 1 }) }
    catch { saveFailed.value = true; return false }
    messages.value = next
    questions.value = nextQuestions
    revision++
    summary = ""
    summaryPoints = undefined
    summaryVersion = undefined
    feedback.value = ""
    return true
  }

  function removeMessages(ids: string[]) {
    const next = removeDialogueMessages(messages.value, questions.value, ids)
    return saveTranscript(next.messages, next.questions)
  }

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
    if (!append([{ speaker: speaker.value, text }])) return
    input.value = ""
    setTimeout(chat.scrollToEnd, 0)
  }

  const selection = messageSelection(() => messages.value, (text, turnIds) => {
    if (!saveQuestions([...questions.value, { id: nextId(), text, turnIds }])) throw new Error("save_failed")
    feedback.value = ""
  }, () => input.blur(), removeMessages)

  function editMessage(message: Message) {
    input.blur()
    openMessageEditor(message, names.value, updated => {
      const next = updateDialogueMessage(messages.value, questions.value, updated)
      return saveTranscript(next.messages, next.questions)
    })
  }

  function apply(analysis: Analysis, next: Message[]) {
    const nextQuestions = reconcileReviewQuestions(analysis, next, questions.value, nextId)
    try {
      store({ messages: next, questions: nextQuestions, summary: analysis.summary, summaryPoints: analysis.summaryPoints,
        summaryVersion: hearingSummaryVersion, revision: analysis.revision })
    }
    catch { saveFailed.value = true; return false }
    messages.value = next
    questions.value = nextQuestions
    summary = analysis.summary
    summaryPoints = analysis.summaryPoints
    summaryVersion = hearingSummaryVersion
    revision = analysis.revision
    feedback.value = ""
    return true
  }

  function saveReview(next: Message[], currentRevision: number) {
    return apply(analyzeMessages(next, currentRevision), next)
  }

  function review() {
    if (closed) return
    send()
    if (!messages.value.length) { feedback.value = "Добавьте реплику."; return }
    if (summary || saveReview(messages.value, revision)) Router.push(protocolScreen(
      readProtocol, answer, saveModelRecap, saveQuestions, appliedAudio ? () => openAudio(true) : undefined,
    ))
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

  function openAudio(replace = false) {
    audio.suspend()
    const back = () => {
      if (!audio.leave()) {
        toast("Остановите или отмените текущую операцию.")
        return
      }
      Router.pop()
      setTimeout(chat.scrollToEnd, 0)
    }
    audioScreen = page([heading("Аудио"), audio.createView()], back).onOpen(audio.resume)
    if (replace) Router.replace(audioScreen)
    else Router.push(audioScreen)
  }

  const answer = (question: Question) => openAnswer(question, updated => {
    if (!saveQuestions(questions.value.map(item => item.id === updated.id ? updated : item))) throw new Error("save_failed")
  }, {
    messages: messages.value, names: names.value,
    next: nextOpenQuestion(questions.value, question.id) ? () => {
      const next = nextOpenQuestion(questions.value, question.id)
      if (next) answer(next)
    } : undefined,
  })
  const chat = timeline(() => ({ messages: messages.value, questions: questions.value, speakers: names.value }),
    { editMessage, editQuestion: answer, beforeMessageMenu: () => input.blur(), follow: true, selection })
  const tabs = meetingTabs(chat, () => questions.value, answer, () => {
    input.blur()
    if (selection.isActive()) selection.clear()
  })

  function back() {
    if (selection.isActive()) { selection.clear(); return }
    if (tabs.back()) return
    if (saveFailed.value && !persist()) return
    closed = true
    input.blur()
    audio.close(stored)
    Router.pop()
  }

  const topAction = { flexGrow: 1, flexShrink: 0, px: 3 } as const

  return frame(UIColumn(
    UIColumn(
      UIColumn(
        UIText(initial ? "Правка заседания" : "Новое заседание").style({
          fontSize: 21, fontWeight: 600, $landscape: { fontSize: 17, lineClamp: 1 },
        }),
        UIText(() => folderLabels(folders.value)).style({ fontSize: 13, color: ink.textMuted, lineClamp: 1 }),
      ).style({
        gap: 3, px: 16, pt: 10, pb: 5, display: () => landscapeKeyboard.value ? "none" : "flex",
        $landscape: { px: 0, py: 0, width: 152, justifyContent: "center" },
      }),
      UIColumn(
        tabs.bar.style({ $landscape: { flexBasis: "33%", px: 0, pb: 0 } }),
        UIRow(
          smallButton("Аудио", () => openAudio(), undefined, 13).style(topAction).named("open-audio-input"),
          audio.canDictate ? smallButton(() => audio.listening() ? "Стоп" : "Диктовать", audio.toggleLive, undefined, 13)
            .style({ ...topAction, display: () => device.width >= 320 || audio.listening() ? "flex" : "none" })
            .named("live-dictation") : null,
          smallButton("Протокол", review, undefined, 13).style(topAction).named("open-review"),
          smallButton("Ещё", () => Router.push(page([
            heading("Заседание"),
            demoRow("Участники", editNames),
            demoRow("Сервер расшифровки", audio.settings).named("asr-settings"),
            demoRow("Сервер разбора", () => { void openHearingServerSettings() }).named("hearing-server-settings"),
            demoRow("Папки", () => chooseFolders(value => {
              const previous = folders.value
              folders.value = value
              if (!persist()) {
                folders.value = previous
                throw new Error("Не удалось сохранить папки.")
              }
            }, folders.value)).named("compose-meeting-folders"),
          ], () => Router.pop()))).style(topAction).named("meeting-options"),
        ).style({
          px: 8, gap: 4, display: () => tabs.questionsOpen() ? "none" : "flex",
          $landscape: { px: 0, flexGrow: 1, flexBasis: 0 },
        }),
      ).style({
        display: () => selection.isActive() ? "none" : "flex",
        $landscape: { flexDirection: "row", flexGrow: 1, flexBasis: 0, minWidth: 360, gap: 8 },
      }),
    ).style({ $landscape: { flexDirection: "row", flexWrap: "wrap", px: 12, py: 5, gap: 8 } }),
    selection.toolbar,
    tabs.pager,
    writingStatus(() => feedback.value ? "" : audio.progressLabel()).style({ px: 16 }),
    UIColumn(() => {
      const status = feedback.value || (!audio.progressLabel() && audio.liveStatus())
      return status ? [caption(status)] : []
    }).style({ px: 16 }),
    UIColumn(() => saveFailed.value ? [
      caption("Не удалось сохранить заседание."),
      smallButton("Повторить", () => { persist() }).style({ alignSelf: "flex-start" }),
    ] : []).style({ px: 16, gap: 4 }),
    UIColumn(
      UIRow(
        ...([0, 1] as const).map(index => smallButton(() => speakerName(index, names.value),
          () => { speaker.value = index }, () => speaker.value === index)
          .style({ maxWidth: "100%", $landscape: { maxWidth: 128 } }).named("speaker-" + index)),
      ).style({ gap: 4, flexWrap: "wrap", $landscape: { flexWrap: "nowrap", flexShrink: 0 } }),
      UIRow(input, smallButton("Отправить", () => send(), () => true).named("send-message"))
        .style({ gap: 6, alignItems: "flex-end", $landscape: { flexGrow: 1, flexBasis: 0, minWidth: 0 } }),
    ).style({ px: 12, pt: 6, pb: "comfort-bottom", gap: 5, borderTop: "1px solid " + ink.border,
      display: () => selection.isActive() || tabs.questionsOpen() ? "none" : "flex",
      $landscape: { flexDirection: "row", alignItems: "flex-end", gap: 10, pb: "max(safe-bottom, 6px)" },
    }).named("message-composer"),
  ).style({ flexGrow: 1, flexShrink: 1, flexBasis: 0 }), back,
  () => tabs.fromQuestion() ? "К вопросам" : tabs.questionsOpen() ? "К диалогу" : "Назад")
}

function showExamples(processing?: MeetingProcessing) {
  const playing = signal<number | null>(null)
  let player: AudioPlayer | undefined
  function stop() {
    const active = player
    player = undefined
    active?.stop()
    playing.value = null
  }
  function play(index: number) {
    const wasPlaying = playing.value === index
    stop()
    if (wasPlaying) return
    try {
      const active = new AudioPlayer(examples[index].audio)
      player = active
      playing.value = index
      active.addEventListener("completed", () => { if (player === active) stop() })
      active.play()
    } catch {
      stop()
      toast("Не удалось воспроизвести аудио.")
    }
  }
  function loadExample(index: number) {
    if (Router.current !== picker) return
    const example = examples[index]
    const messages = example.lines.map(([speaker, text], i) => ({ id: "example-" + index + "-" + i, speaker, text }))
    const report = analyzeMessages(messages, 1)
    const entry: Entry = {
      ...newMeetingIdentity(), title: example.title, speakers: example.speakers, messages,
      folders: [existingFolder("Примеры") ?? "Примеры"], exampleAudioId: example.id,
      questions: reconcileReviewQuestions(report, messages, [], nextId),
      revision: report.revision, summary: report.summary, summaryPoints: report.summaryPoints, summaryVersion: hearingSummaryVersion,
    }
    try {
      saveMeeting(entry)
    } catch {
      toast("Не удалось сохранить пример.")
      return
    }
    Router.replace(compose(entry, processing))
  }

  const picker = page([
    heading("Примеры"),
    caption("Фрагменты реальных заседаний с диалогом и вопросами."),
    ...examples.map((example, index) => UIColumn(
      demoRow(example.title, () => loadExample(index)).named("example-" + index),
      smallButton(() => playing.value === index ? "Остановить" : "Слушать запись", () => play(index))
        .style({ alignSelf: "flex-start" }).named("example-audio-" + index),
    ).style({ gap: 5 })),
  ], () => Router.pop()).onClose(stop)
  Router.push(picker)
}

function startApp(processing?: MeetingProcessing) {
  Router.init(page([
    homeIntro(),
    historyWritable() ? action("Новое заседание", () => Router.push(compose(undefined, processing))).named("new-meeting") : null,
    ...journalSections(entry => Router.push(compose(entry, processing)),
      folder => Router.push(compose(undefined, processing, folder))),
    historyWritable() ? demoRow("Открыть пример", () => showExamples(processing)).named("home-examples") : null,
  ]))
}

startApp()
