import { analyzeExample, examples } from "./src/meeting/examples"
import { analyzeHearingLocally, hearingSummaryVersion, reconcileReviewQuestions } from "./src/meeting/hearing-review"
import { protocolScreen } from "./src/ui/protocol"
import { modelRecapVersion } from "./src/meeting/recap"
import { dialogueForReview, dialogueFromAudio, removeDialogueMessages } from "./src/meeting/dialogue"
import type { Message, Question, Speaker } from "./src/meeting/dialogue"
import type { Analysis, MeetingProcessing } from "./src/contracts/meeting-engine"
import type { Entry } from "./src/meeting/history"
import { audioInput } from "./src/ui/audio-input"
import { openHearingServerSettings } from "./src/ui/analysis-settings"
import { transcriptDraft } from "./src/ui/transcript-draft"
import { confirmMessageDeletion, meetingTabs, messageSelection, openAnswer, smallButton, speakerName, timeline } from "./src/ui/dialogue"
import { chooseFolders, folderLabels, historyWritable, journalSections, saveMeeting } from "./src/ui/journal"
import { action, caption, demoRow, field, frame, heading, homeIntro, ink, landscapeKeyboard, page } from "./src/ui/notebook"

let sequence = 0

function compose(initial?: Entry, processing?: MeetingProcessing, sourceFolder?: string, showAudio = false) {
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
  let summaryVersion = initial?.summaryVersion
  let revision = initial?.revision ?? 1
  let closed = false
  let stored = !!initial
  const audioName = signal(initial?.audioName)
  const exampleAudioId = signal(initial?.exampleAudioId)
  const saveFailed = signal(false)
  let audioScreen: UIScreen | undefined

  function store(draft: Pick<Entry, "messages" | "questions" | "summary" | "summaryVersion" | "revision"> = {
    messages: messages.value, questions: questions.value, summary, summaryVersion, revision,
  }, force = false) {
    if (!draft.messages.length && !stored && !force) return
    const entry: Entry = {
      id, date: dateLabel, title: title.value || "Заседание от " + dateLabel,
      ...draft, speakers: names.value, folders: folders.value, audioName: audioName.value,
      exampleAudioId: exampleAudioId.value,
    }
    saveMeeting(entry)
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
    if (!items.length) return
    messages.value = [...messages.value, ...items.map(item => ({ ...item, id: nextId() }))]
    revision++
    summary = ""
    summaryVersion = undefined
    feedback.value = ""
    persist()
  }

  const readProtocol = () => ({ messages: messages.value, questions: questions.value, speakers: names.value,
    summary, summaryVersion })
  function saveModelRecap(text: string) {
    summary = text
    summaryVersion = modelRecapVersion
    persist()
  }
  function saveQuestions(next: Question[]) {
    try { store({ messages: messages.value, questions: next, summary, summaryVersion, revision }) }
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
      read: () => {
        const example = examples.find(item => item.id === exampleAudioId.value)
        return example ? { key: "example-" + example.id, name: example.title + ".mp3", asset: example.audio } : undefined
      },
      detach: () => {
        const previous = exampleAudioId.value
        exampleAudioId.value = undefined
        if (persist()) return true
        exampleAudioId.value = previous
        return false
      },
    },
    turns => {
      const next = [...messages.value, ...dialogueFromAudio(turns).map(item => ({ ...item, id: nextId() }))]
      if (!saveTranscript(next)) throw new Error("save_failed")
    }, openTranscriptDraft,
    processing ? (file, active) => processing.transcribeFile(file, active) : undefined)

  function openTranscriptDraft() {
    if (closed || Router.current !== audioScreen || !audio.draft().length) return
    Router.replace(transcriptDraft(audio.draft, () => names.value, audio.updateDraft, () => {
      if (!audio.applyDraft(draft => saveReview([
        ...messages.value, ...draft.map(item => ({ ...item, id: nextId() })),
      ], revision + 1))) return false
      Router.replace(protocolScreen(readProtocol, answer, saveModelRecap, saveQuestions))
      return true
    }, () => openAudio(true)))
  }

  function saveTranscript(next: Message[], nextQuestions = questions.value) {
    try { store({ messages: next, questions: nextQuestions, summary: "", revision: revision + 1 }) }
    catch { saveFailed.value = true; return false }
    messages.value = next
    questions.value = nextQuestions
    revision++
    summary = ""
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
    append([{ speaker: speaker.value, text }])
    input.value = ""
    setTimeout(chat.scrollToEnd, 0)
  }

  const selection = messageSelection(() => messages.value, (text, turnIds) => {
    if (!saveQuestions([...questions.value, { id: nextId(), text, turnIds }])) throw new Error("save_failed")
    feedback.value = ""
  }, () => input.blur(), 13, removeMessages)

  function editMessage(message: Message) {
    const edit = field("Реплика")
    const manual = questions.value.find(question => !question.suggested
      && question.turnIds.length === 1 && question.turnIds[0] === message.id)
    const question = field("Вопрос", "Что уточнить?", true)
    const selected = signal(message.speaker)
    const error = signal("")
    edit.input.value = message.text
    question.input.value = manual?.text ?? ""
    edit.input.named("edit-message-text")
    question.input.named("edit-message-question")
    Router.push(page([
      heading("Реплика"),
      UIRow(...([0, 1, null] as const).map(index => smallButton(
        speakerName(index, names.value), () => { selected.value = index }, () => selected.value === index,
      ).named("assign-speaker-" + index))).style({ gap: 6, flexWrap: "wrap" }),
      edit.node,
      question.node,
      action("Готово", () => {
        const text = edit.input.value.trim()
        if (!text) { error.value = "Введите текст реплики."; return }
        const changed = text !== message.text || selected.value !== message.speaker
        let nextQuestions = questions.value
        if (changed) {
          nextQuestions = nextQuestions.flatMap(item => {
            if (!item.turnIds.includes(message.id)) return [item]
            if (item.suggested && !item.note && !item.agreement && !item.answer) return []
            return [{ ...item, suggested: false, resolved: false, agreement: item.agreement
              ? { ...item.agreement, confirmed: [false, false] as [boolean, boolean] } : undefined }]
          })
        }
        const value = question.input.value.trim()
        if (value !== (manual?.text ?? "")) {
          nextQuestions = nextQuestions.filter(item => item.id !== manual?.id)
          if (value) nextQuestions.push({
            id: manual?.id ?? nextId(), text: value, turnIds: [message.id], note: manual?.note,
          })
        }
        const saved = changed
          ? saveTranscript(messages.value.map(item => item.id === message.id
            ? { ...item, text, speaker: selected.value } : item), nextQuestions)
          : nextQuestions === questions.value || saveQuestions(nextQuestions)
        if (!saved) {
          error.value = "Не удалось сохранить правку."
          return
        }
        edit.input.blur()
        question.input.blur()
        Router.pop()
      }).named("save-message"),
      smallButton("Удалить реплику", () => {
        edit.input.blur()
        question.input.blur()
        confirmMessageDeletion(1, () => removeMessages([message.id]), () => Router.pop())
      }).named("delete-message"),
      UIColumn(() => error.value ? [caption(error.value)] : []),
    ], () => Router.pop()))
  }

  function apply(analysis: Analysis, next: Message[]) {
    const nextQuestions = reconcileReviewQuestions(analysis, next, questions.value, nextId)
    try {
      store({ messages: next, questions: nextQuestions, summary: analysis.summary,
        summaryVersion: hearingSummaryVersion, revision: analysis.revision })
    }
    catch { saveFailed.value = true; return false }
    messages.value = next
    questions.value = nextQuestions
    summary = analysis.summary
    summaryVersion = hearingSummaryVersion
    revision = analysis.revision
    feedback.value = ""
    return true
  }

  function saveReview(next: Message[], currentRevision: number) {
    const source = dialogueForReview(next)
    const report = analyzeExample(source, currentRevision) ?? analyzeHearingLocally(source, currentRevision)
    return apply(report, next)
  }

  function review() {
    if (closed) return
    send()
    if (!messages.value.length) { feedback.value = "Добавьте реплику."; return }
    if (summary || saveReview(messages.value, revision)) Router.push(protocolScreen(readProtocol, answer, saveModelRecap, saveQuestions))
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
    audioScreen = page([
      heading("Аудио"),
      audio.createView(),
      action("К диалогу", back).named("audio-to-turns"),
    ], back).onOpen(audio.resume)
    if (replace) Router.replace(audioScreen)
    else Router.push(audioScreen)
  }

  function loadExample(index: number) {
    if (messages.value.length || input.value.trim()) return
    const example = examples[index]
    const previousTitle = title.value
    const previousNames = names.value
    const previousRecording = exampleAudioId.value
    title.value = example.title
    names.value = example.speakers
    exampleAudioId.value = example.id
    const next = example.lines.map(([slot, text], i) => ({
      id: "example-" + index + "-" + i, speaker: slot, text,
    }))
    if (saveReview(next, revision + 1)) Router.pop()
    else {
      title.value = previousTitle
      names.value = previousNames
      exampleAudioId.value = previousRecording
      toast("Не удалось сохранить пример.")
    }
  }

  function showExamples() {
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
    Router.push(page([
      heading("Примеры"),
      caption("Фрагменты реальных заседаний с диалогом и вопросами."),
      ...examples.map((example, index) => UIColumn(
        demoRow(example.title, () => loadExample(index)).named("example-" + index),
        smallButton(() => playing.value === index ? "Остановить" : "Слушать запись", () => play(index))
          .style({ alignSelf: "flex-start" }).named("example-audio-" + index),
      ).style({ gap: 5 })),
    ], () => Router.pop()).onClose(stop))
  }

  const answer = (question: Question) => openAnswer(question, updated => {
    if (!saveQuestions(questions.value.map(item => item.id === updated.id ? updated : item))) throw new Error("save_failed")
  })
  const chat = timeline(() => ({ messages: messages.value, questions: questions.value, speakers: names.value }),
    { editMessage, editQuestion: answer, follow: true, selection })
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
          audio.canDictate ? smallButton(() => audio.listening() ? "Стоп" : "Слушать", audio.toggleLive, undefined, 13)
            .style({ ...topAction, display: () => device.width >= 320 || audio.listening() ? "flex" : "none" }) : null,
          smallButton("Протокол", review, undefined, 13).style(topAction).named("open-review"),
          selection.button.style(topAction),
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
    UIColumn(() => messages.value.length ? [] : [
      smallButton("Открыть пример", showExamples).named("open-examples"),
    ]).style({ px: 16, pt: 7, alignItems: "flex-start",
      display: () => tabs.questionsOpen() || landscapeKeyboard.value ? "none" : "flex",
    }),
    tabs.pager,
    UIColumn(() => {
      const status = feedback.value || audio.liveStatus()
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
  () => tabs.fromQuestion() ? "К вопросам" : tabs.questionsOpen() ? "К диалогу" : "Назад").onOpen(() => {
    if (!showAudio) return
    showAudio = false
    setTimeout(() => openAudio(), 0)
  })
}

function startApp(processing?: MeetingProcessing) {
  Router.init(page([
    homeIntro(),
    historyWritable() ? action("Новое заседание", () => Router.push(compose(undefined, processing))).named("new-meeting") : null,
    ...journalSections((entry, audio) => Router.push(compose(entry, processing, undefined, audio)),
      folder => Router.push(compose(undefined, processing, folder))),
  ]))
}

startApp()
