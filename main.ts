import { analyzeExample, examples } from "./src/meeting/examples"
import { analyzeHearingLocally } from "./src/meeting/hearing-review"
import { protocolScreen } from "./src/ui/protocol"
import { dialogueFromAudio } from "./src/meeting/dialogue"
import type { Message, Question, Speaker } from "./src/meeting/dialogue"
import type { Analysis, MeetingProcessing } from "./src/contracts/meeting-engine"
import type { Entry } from "./src/meeting/history"
import { audioInput } from "./src/ui/audio-input"
import { deviceSpeechAvailable, deviceSpeechView } from "./src/meeting/device-speech"
import { meetingTabs, messageSelection, openAnswer, smallButton, speakerName, timeline } from "./src/ui/dialogue"
import { chooseFolders, folderLabels, journalSections, saveMeeting } from "./src/ui/journal"
import { action, caption, demoRow, field, frame, heading, homeIntro, ink, page } from "./src/ui/notebook"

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
  let revision = initial?.revision ?? 1
  let closed = false
  let stored = !!initial
  const audioName = signal(initial?.audioName)
  let audioDevice = initial?.audioDevice ?? false
  let audioJob = initial?.audioJob
  const saveFailed = signal(false)

  function store(draft = { messages: messages.value, questions: questions.value, summary, revision }) {
    if (!draft.messages.length && !audioName.value && !stored) return
    const entry: Entry = {
      id, date: dateLabel, title: title.value || "Заседание от " + dateLabel,
      ...draft, speakers: names.value, folders: folders.value, audioName: audioName.value, audioDevice, audioJob,
    }
    saveMeeting(entry)
    stored = true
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

  const readProtocol = () => ({ messages: messages.value, questions: questions.value, speakers: names.value, summary })
  function rememberAudio(name?: string, deviceAudio = false) {
    audioName.value = name
    audioDevice = Boolean(deviceAudio && name)
    persist()
  }
  const audio = audioInput(id, () => audioName.value, rememberAudio, (turns, recorded) => {
    const next = [...messages.value, ...dialogueFromAudio(turns).map(item => ({ ...item, id: nextId() }))]
    if (recorded ? !saveReview(next, revision + 1) : !saveTranscript(next)) throw new Error("save_failed")
  }, processing ? (file, active) => processing.transcribeFile(file, active) : undefined, () => {
    if (!closed) Router.replace(protocolScreen(readProtocol, answer))
  })

  function saveTranscript(next: Message[]) {
    try { store({ messages: next, questions: questions.value, summary: "", revision: revision + 1 }) }
    catch { saveFailed.value = true; return false }
    messages.value = next
    revision++
    summary = ""
    feedback.value = ""
    return true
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
            return [{ ...item, suggested: false, resolved: false, agreement: item.agreement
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

  function apply(analysis: Analysis, next: Message[]) {
    const ids = new Set(next.map(item => item.id))
    const previous = questions.value
    const kept = previous.filter(question => !question.suggested)
    const seen = new Set<string>()
    const generated = analysis.questions.flatMap(question => {
      if (!Array.isArray(question?.turnIds) || (question.turnIds.length < 1 || question.turnIds.length > 2)
        || new Set(question.turnIds).size !== question.turnIds.length || !question.turnIds.every(id => ids.has(id))
        || typeof question.question !== "string" || !question.question.trim()) return []
      const text = question.question.trim()
      const key = JSON.stringify([question.turnIds, text])
      if (seen.has(key)) return []
      seen.add(key)
      const existing = previous.find(item => item.text === text
        && item.turnIds.length === question.turnIds.length && item.turnIds.every((id, index) => id === question.turnIds[index]))
      if (existing) return kept.includes(existing) ? [] : [existing]
      return [{ id: nextId(), text, turnIds: [...question.turnIds], suggested: true }]
    })
    const answered = previous.filter(item => item.suggested && (item.note || item.agreement || item.answer || item.resolved)
      && !generated.includes(item))
    const nextQuestions = [...kept, ...generated, ...answered]
    try { store({ messages: next, questions: nextQuestions, summary: analysis.summary, revision: analysis.revision }) }
    catch { saveFailed.value = true; return false }
    messages.value = next
    questions.value = nextQuestions
    summary = analysis.summary
    revision = analysis.revision
    feedback.value = ""
    return true
  }

  function saveReview(next: Message[], currentRevision: number) {
    const source = next.map(({ id, text, speaker: slot, startMs, endMs }) => ({
      id, text, startMs, endMs, speakerId: slot === null ? undefined : String(slot),
    }))
    const report = analyzeExample(source, currentRevision) ?? analyzeHearingLocally(source, currentRevision)
    return apply(report, next)
  }

  function review() {
    if (closed) return
    send()
    if (!messages.value.length) { feedback.value = "Добавьте реплику."; return }
    if (summary || saveReview(messages.value, revision)) Router.push(protocolScreen(readProtocol, answer))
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
    const back = () => {
      if (!audio.leave()) {
        toast("Остановите или отмените текущую операцию.")
        return
      }
      Router.pop()
      setTimeout(chat.scrollToEnd, 0)
    }
    if (deviceSpeechAvailable && (audioDevice || !audio.usesServer())) {
      let active = true
      const { view, status } = deviceSpeechView(id, {
        attach: name => { if (active) rememberAudio(name, true) },
        transcript: (job, turns, name) => {
          if (!active || closed) return
          if (audioJob === job) {
            Router.replace(protocolScreen(readProtocol, answer))
            return
          }
          const next = [...messages.value, ...dialogueFromAudio(turns).map(item => ({ ...item, id: nextId() }))]
          const previous = audioJob
          audioJob = job
          audioName.value = name
          audioDevice = true
          if (!saveReview(next, revision + 1)) {
            audioJob = previous
            toast("Не удалось сохранить реплики.")
            return
          }
          Router.replace(protocolScreen(readProtocol, answer))
        },
      })
      Router.push(frame(UIColumn(
        UIColumn(() => status.value ? [caption(status.value)] : []).style({ px: 16 }),
        view,
        smallButton("К диалогу", back).style({ alignSelf: "flex-start", mx: 12, my: 5 }),
      ).style({ flexGrow: 1, flexShrink: 1 }), back).onClose(() => { active = false }))
      return
    }
    Router.push(page([
      heading("Аудио"),
      audio.createView(),
      action("К диалогу", back).named("audio-to-turns"),
    ], back).onOpen(audio.resume))
  }

  function loadExample(index: number) {
    if (messages.value.length || input.value.trim()) return
    const example = examples[index]
    title.value = example.title
    names.value = example.speakers
    const next = example.lines.map(([slot, text], i) => ({
      id: "example-" + index + "-" + i, speaker: slot, text,
    }))
    if (saveReview(next, revision + 1)) Router.pop()
    else toast("Не удалось сохранить пример.")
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
      caption("Учебные заседания с синтетическими аудиозаписями."),
      ...examples.map((example, index) => UIColumn(
        demoRow(example.title, () => loadExample(index)).named("example-" + index),
        smallButton(() => playing.value === index ? "Остановить" : "Слушать запись", () => play(index))
          .style({ alignSelf: "flex-start" }).named("example-audio-" + index),
      ).style({ gap: 5 })),
    ], () => Router.pop()).onClose(stop))
  }

  const answer = (question: Question) => openAnswer(question, updated => {
    questions.value = questions.value.map(item => item.id === updated.id ? updated : item)
    persist()
  })
  const chat = timeline(() => ({ messages: messages.value, questions: questions.value, speakers: names.value }),
    { editMessage, editQuestion: answer, follow: true, selection })
  const tabs = meetingTabs(() => questions.value, chat.jump, answer, () => input.blur())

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
        UIText(initial ? "Правка заседания" : "Новое заседание").style({ fontSize: 21, fontWeight: 600 }),
        UIText(() => folderLabels(folders.value)).style({ fontSize: 13, color: ink.textMuted, lineClamp: 1 }),
      ).style({ gap: 3, flexGrow: 1, flexBasis: 0 }),
    ).style({ px: 16, pt: 10, pb: 5, gap: 6, alignItems: "center" }),
    tabs.bar.style({ display: () => selection.isActive() ? "none" : "flex" }),
    UIRow(
      smallButton("Аудио", openAudio).style(topAction).named("open-audio-input"),
      audio.canDictate ? smallButton(() => audio.listening() ? "Стоп" : "Слушать", audio.toggleLive)
        .style(topAction) : null,
      smallButton("Протокол", review).style(topAction).named("open-review"),
      selection.button.style(topAction),
      smallButton("Ещё", () => Router.push(page([
        heading("Заседание"),
        demoRow("Участники", editNames),
        demoRow("Сервер расшифровки", audio.settings).named("asr-settings"),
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
      caption("Не удалось сохранить заседание."),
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
  ).style({ flexGrow: 1, flexShrink: 1 }), back).onOpen(() => {
    if (!showAudio) return
    showAudio = false
    setTimeout(openAudio, 0)
  })
}

function startApp(processing?: MeetingProcessing) {
  Router.init(page([
    homeIntro(),
    action("Новое заседание", () => Router.push(compose(undefined, processing))).named("new-meeting"),
    ...journalSections((entry, audio) => Router.push(compose(entry, processing, undefined, audio)),
      folder => Router.push(compose(undefined, processing, folder))),
  ]))
}

startApp()
