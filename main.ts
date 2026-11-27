import { analyzeExample, examples } from "./src/meeting/examples"
import { loadHistory, saveEntry } from "./src/meeting/history"
import type { Entry } from "./src/meeting/history"
import {
  action, caption, demoRow, field, heading, homeIntro, ink, page, questionNote, quote, sectionTitle,
} from "./src/ui/notebook"

let historyReadable = true
const history = signal<Entry[]>([])
try {
  history.value = loadHistory()
} catch {
  historyReadable = false
}

let nextMeeting = 0

function showEntry(entry: Entry, justSaved = false) {
  const savedLabel = UIText("✓  Сохранено в журнале").style({
    color: ink.accent, fontWeight: 600, fontSize: 14,
  })
  const screen = page([
    justSaved ? savedLabel : null,
    heading(entry.title),
    caption(entry.date),
    entry.question ? questionNote("Открытый вопрос", entry.question) : null,
    caption(entry.summary),
    quote(entry.quotes[0], 1),
    quote(entry.quotes[1], 2),
    action("К встречам", () => Router.pop(0)).named("back-to-meetings"),
  ], () => Router.pop(0))
  return justSaved ? screen.onOpen(() => {
    savedLabel.animateFrom({ opacity: 0.25, duration: 180 })
  }) : screen
}

function compose() {
  const first = field("Первый участник", "Например, «Финал в пятницу?»")
  const second = field("Второй участник", "Что прозвучало в ответ?")
  const feedback = signal("")
  const selectedExample = signal("")
  const date = new Date()
  const dateLabel = String(date.getDate()).padStart(2, "0") + "."
    + String(date.getMonth() + 1).padStart(2, "0") + "." + date.getFullYear()
  const id = date.getTime() + "-" + (++nextMeeting)
  let revision = 0

  function review() {
    const a = first.input.value.trim()
    const b = second.input.value.trim()
    if (!a || !b) {
      feedback.value = "Добавьте обе реплики."
      return
    }
    first.input.blur()
    second.input.blur()
    const analysis = analyzeExample([{ id: "first", text: a }, { id: "second", text: b }], ++revision)
    const generatedQuestion = analysis?.questions[0]?.question
    const question = generatedQuestion
      ? field("Свой вариант вопроса", "Можно оставить предложенный", true)
      : field("Открытый вопрос", "Что нужно уточнить?", true)
    const saveError = signal("")
    const summary = analysis?.summary ?? "Реплики записаны вручную."
    let saved = false
    const note = generatedQuestion ? questionNote("Стоит уточнить", generatedQuestion) : null
    const reviewScreen = page([
      UIColumn(heading("Разбор встречи"), caption(analysis ? "Демонстрационный разбор"
        : "Запишите свой вопрос к этим репликам.")).style({ gap: 5 }),
      note,
      UIColumn(quote(a, 1), quote(b, 2)).style({ gap: 8 }),
      ...(analysis && !generatedQuestion ? [caption(summary)] : []),
      question.node,
      action("Сохранить итог", () => {
        if (saved) return
        const openQuestion = question.input.value.trim() || generatedQuestion || ""
        if (!historyReadable) {
          saveError.value = "История повреждена. Прежние записи сохранены."
          return
        }
        const entry: Entry = {
          id, date: dateLabel, title: analysis?.questions[0]?.topic ?? "Встреча от " + dateLabel,
          quotes: [a, b], summary, question: openQuestion,
        }
        try {
          history.value = saveEntry(entry, history.value)
        } catch {
          saveError.value = "Не удалось сохранить итог. Попробуйте ещё раз."
          return
        }
        saved = true
        question.input.blur()
        Router.replace(showEntry(entry, true))
      }).named("save-meeting"),
      UIColumn(() => saveError.value ? [
        UIText(saveError.value).style({ color: ink.danger, fontSize: 14 }),
      ] : []),
    ], () => Router.pop())
    if (note) reviewScreen.onOpen(() => { note.animateFrom({ opacity: 0.45, duration: 180 }) })
    Router.push(reviewScreen)
  }

  return page([
    heading("Новая встреча"),
    caption("Добавьте две реплики, которые хотите сохранить."),
    first.node,
    second.node,
    action("Открыть разбор", review).named("open-review"),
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
  ], () => Router.pop())
}

Router.init(page([
  homeIntro(),
  action("Новая встреча", () => Router.push(compose())).named("new-meeting"),
  sectionTitle("Встречи"),
  ...(historyReadable ? [] : [caption("Не удалось открыть локальную историю.")]),
  UIColumn(() => {
    const entries = history.value
    return entries.length ? entries.map(entry => UIButton(UIColumn(
      caption(entry.date),
      sectionTitle(entry.title),
      ...(entry.question ? [caption(entry.question)] : []),
    ).style({ gap: 5, flexGrow: 1 })).style({
      minHeight: 56, p: 14, bgColor: ink.surface, borderRadius: 13,
      border: "1px solid " + ink.border, $pressed: { opacity: 0.7 },
    }).onClick(() => Router.push(showEntry(entry))).named("history-" + entry.id)) : historyReadable
      ? [caption("Сохранённых встреч пока нет.")]
      : []
  }).style({ gap: 10 }),
]))
