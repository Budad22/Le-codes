import { analyzeExample, examples } from "./src/meeting/examples"
import type { MeetingProcessing, Turn } from "./src/contracts/meeting-engine"
import type { Entry } from "./src/meeting/history"
import { splitTranscript } from "./src/meeting/transcript"
import { audioInput } from "./src/ui/audio-input"
import { chooseFolder, folderLabel, journalSections, saveMeeting, showEntry } from "./src/ui/journal"
import {
  action, caption, demoRow, field, heading, homeIntro, ink, page, questionNote, quote, sectionTitle,
} from "./src/ui/notebook"

let nextMeeting = 0

function compose(initial?: Entry, processing?: MeetingProcessing, sourceFolder?: string) {
  const first = field("Первый участник", "Например, «Финал в пятницу?»")
  const second = field("Второй участник", "Что прозвучало в ответ?")
  first.input.named("first-turn")
  second.input.named("second-turn")
  const feedback = signal("")
  const selectedExample = signal("")
  const folder = signal(initial ? initial.folder : sourceFolder || undefined)
  const speakerNames = signal<[string, string]>(initial?.speakers ?? ["", ""])
  first.input.value = initial?.quotes[0] ?? ""
  second.input.value = initial?.quotes[1] ?? ""
  const date = new Date()
  const dateLabel = initial?.date ?? (String(date.getDate()).padStart(2, "0") + "."
    + String(date.getMonth() + 1).padStart(2, "0") + "." + date.getFullYear())
  const id = initial?.id ?? (date.getTime() + "-" + (++nextMeeting))
  let reviewPending = false
  let closed = false
  const unassigned = signal<{ id: number; text: string }[]>([])
  let nextFragment = 0
  const inputs = [first.input, second.input] as const
  function append(index: 0 | 1, chunks: string[]) {
    if (chunks.length) {
      const input = inputs[index]
      input.value = [input.value.trim(), ...chunks].filter(Boolean).join("\n")
    }
  }
  const audio = audioInput(turns => {
    const { speakers, unassigned: pending } = splitTranscript(turns)
    append(0, speakers[0])
    append(1, speakers[1])
    unassigned.value = [...unassigned.value, ...pending.map(text => ({ id: ++nextFragment, text }))]
  }, processing ? file => processing.transcribeFile(file) : undefined)

  function editNames() {
    if (reviewPending) return
    const left = field("Имя первого участника", "Необязательно", true)
    const right = field("Имя второго участника", "Необязательно", true)
    left.input.value = speakerNames.value[0]
    right.input.value = speakerNames.value[1]
    Router.push(page([
      heading("Участники"),
      left.node,
      right.node,
      action("Сохранить имена", () => {
        speakerNames.value = [left.input.value.trim(), right.input.value.trim()]
        left.input.blur()
        right.input.blur()
        Router.pop()
      }),
    ], () => Router.pop()))
  }

  async function review() {
    if (reviewPending || closed) return
    if (audio.active()) {
      feedback.value = "Завершите или отмените диктовку перед разбором."
      return
    }
    if (unassigned.value.length) {
      feedback.value = "Назначьте участников распознанным фрагментам перед разбором."
      return
    }
    const a = first.input.value.trim()
    const b = second.input.value.trim()
    if (!a && !b) {
      feedback.value = "Добавьте хотя бы одну реплику."
      return
    }
    first.input.blur()
    second.input.blur()
    const changed = !initial || a !== initial.quotes[0] || b !== initial.quotes[1]
      || speakerNames.value.some((name, i) => name !== (initial.speakers?.[i] ?? ""))
    const revision = (initial?.revision ?? (initial ? 1 : 0)) + Number(changed)
    const names = speakerNames.value
    const turns: [Turn, Turn] = [
      { id: "first", text: a, speakerId: names[0] },
      { id: "second", text: b, speakerId: names[1] },
    ]
    const source = turns.filter(turn => turn.text)
    const sourceIds = new Set(source.map(turn => turn.id))
    const demo = analyzeExample(turns, revision)
    let analysis = demo
    if (!demo && processing) {
      reviewPending = true
      feedback.value = "Проверяем готовность локальной модели…"
      try {
        const ready = await processing.prepare()
        if (closed) return
        if (!ready.analysis) throw new Error("Engine is not ready")
        feedback.value = "Разбираем реплики…"
        const candidate = await processing.analyze(source, revision)
        if (closed || a !== first.input.value.trim() || b !== second.input.value.trim()
          || names !== speakerNames.value) {
          feedback.value = "Реплики изменились. Запустите разбор ещё раз."
          return
        }
        if (candidate.revision !== revision || typeof candidate.summary !== "string"
          || !Array.isArray(candidate.summaryTurnIds) || !candidate.summaryTurnIds.every(id => sourceIds.has(id))
          || !Array.isArray(candidate.questions)) {
          throw new Error("Invalid analysis result")
        }
        analysis = {
          ...candidate,
          questions: candidate.questions.filter(question =>
            Array.isArray(question?.turnIds) && question.turnIds.length === 2
            && question.turnIds[0] !== question.turnIds[1]
            && question.turnIds.every((id: unknown) => typeof id === "string" && sourceIds.has(id))
            && typeof question.topic === "string" && typeof question.question === "string"),
        }
      } catch {
        if (!closed) feedback.value = "Локальный анализ недоступен. Реплики можно сохранить вручную."
      } finally {
        reviewPending = false
      }
      if (closed) return
    } else feedback.value = ""
    const generatedQuestion = analysis?.questions[0]?.question
    const question = generatedQuestion
      ? field("Свой вариант вопроса", "Можно оставить предложенный", true)
      : field("Открытый вопрос", "Что нужно уточнить?", true)
    if (!changed && initial) question.input.value = initial.question
    const saveError = signal("")
    const summary = (!changed ? initial?.summary : undefined) ?? analysis?.summary ?? "Реплики записаны вручную."
    let saved = false
    const note = generatedQuestion ? questionNote("Стоит уточнить", generatedQuestion) : null
    const reviewScreen = page([
      UIColumn(heading("Разбор встречи"), caption(demo ? "Демонстрационный разбор"
        : analysis ? "Локальный разбор" : "Запишите свой вопрос к этим репликам.")).style({ gap: 5 }),
      note,
      UIColumn(a ? quote(a, 1, names[0]) : null, b ? quote(b, 2, names[1]) : null).style({ gap: 8 }),
      ...(analysis && !generatedQuestion ? [caption(summary)] : []),
      question.node,
      UIColumn(() => [demoRow("Папка: " + folderLabel(folder.value), () => {
        question.input.blur()
        chooseFolder(selected => { folder.value = selected })
      }).named("select-meeting-folder")]),
      action("Сохранить итог", () => {
        if (saved) return
        const openQuestion = question.input.value.trim() || generatedQuestion || ""
        const entry: Entry = {
          id, date: dateLabel, title: (!changed ? initial?.title : undefined)
            ?? analysis?.questions[0]?.topic ?? "Встреча от " + dateLabel,
          quotes: [a, b], summary, question: openQuestion, folder: folder.value, speakers: speakerNames.value, revision,
          note: initial?.note,
          agreement: !changed && initial?.question === openQuestion ? initial.agreement : undefined,
        }
        try {
          saveMeeting(entry)
        } catch (cause) {
          saveError.value = cause instanceof Error ? cause.message : "Не удалось сохранить итог."
          return
        }
        saved = true
        audio.close()
        question.input.blur()
        if (initial) Router.pop(-2)
        else Router.replace(showEntry(entry, true, item => Router.push(compose(item, processing)),
          sourceFolder === undefined ? undefined : () => Router.pop(-2)))
      }).named("save-meeting"),
      UIColumn(() => saveError.value ? [
        UIText(saveError.value).style({ color: ink.danger, fontSize: 14 }),
      ] : []),
    ], () => Router.pop())
    if (note) reviewScreen.onOpen(() => { note.animateFrom({ opacity: 0.45, duration: 180 }) })
    Router.push(reviewScreen)
  }

  return page([
    heading(initial ? "Редактирование встречи" : "Новая встреча"),
    sourceFolder !== undefined ? caption("Папка: " + folderLabel(sourceFolder)) : null,
    caption("Добавьте реплики, которые хотите сохранить."),
    demoRow("Записать или импортировать аудио", () => {
      if (reviewPending) return
      audio.suspend()
      const back = () => { audio.suspend(); Router.pop() }
      Router.push(page([
        heading("Аудио встречи"),
        caption("Записывайте разговор с согласия участников. В историю сохраняется текст встречи."),
        audio.createView(),
        action("К репликам", back).named("audio-to-turns"),
      ], back))
    }).named("open-audio-input"),
    first.node,
    audio.dictate(first.input),
    second.node,
    audio.dictate(second.input),
    audio.dictationControls,
    UIColumn(() => unassigned.value.length ? [
      sectionTitle("Фрагменты без автора"),
      ...unassigned.value.map(fragment => UIColumn(
        caption(fragment.text),
        ...([0, 1] as const).map(index => demoRow(
          speakerNames.value[index] || (index === 0 ? "Первому участнику" : "Второму участнику"),
          () => {
            append(index, [fragment.text])
            unassigned.value = unassigned.value.filter(item => item.id !== fragment.id)
            feedback.value = ""
          },
        ).named("assign-fragment-" + index)),
      ).style({ gap: 4 })),
    ] : []).style({ gap: 8 }),
    action("Открыть разбор", () => { void review() }).named("open-review"),
    demoRow("Имена участников", editNames),
    UIColumn(() => feedback.value ? [UIText(feedback.value).style({
      color: ink.danger, fontSize: 14,
    })] : []),
    UIColumn(sectionTitle("Попробовать на примере"),
    ...examples.map((example, index) => demoRow(example.title, () => {
      first.input.value = example.lines[0]
      second.input.value = example.lines[1]
      first.input.blur()
      second.input.blur()
      feedback.value = ""
      selectedExample.value = "Подставлен пример «" + example.title + "»."
    }).named("example-" + index)),
    UIColumn(() => selectedExample.value ? [caption(selectedExample.value)] : []),
    ).style({ gap: 5 }),
  ], () => { closed = true; audio.close(); Router.pop() })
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
