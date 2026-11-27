import { analyzeExample, examples } from "./src/meeting/examples"
import { loadHistory, saveEntry } from "./src/meeting/history"
import type { Entry } from "./src/meeting/history"
import { action, caption, field, heading, ink, page, quote } from "./src/ui/notebook"

let historyReadable = true
const history = signal<Entry[]>([])
try {
  history.value = loadHistory()
} catch {
  historyReadable = false
}

let nextMeeting = 0

function showEntry(entry: Entry) {
  return page([
    heading(entry.title),
    caption(entry.date),
    UIText(entry.summary).style({ fontSize: 17, lineHeight: "1.45em" }),
    ...(entry.question ? [UIColumn(
      caption("Открытый вопрос"),
      UIText(entry.question).style({ fontSize: 23, fontWeight: 700 }),
    ).style({ p: 16, gap: 6, bgColor: ink.annotation })] : []),
    quote(entry.quotes[0], "Первый участник"),
    quote(entry.quotes[1], "Второй участник"),
    action("К встречам", () => Router.pop(0), true).named("back-to-meetings"),
  ], () => Router.pop(0))
}

function compose() {
  const first = field("Первый участник", "", "Например, «Финал в пятницу?»")
  const second = field("Второй участник")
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
      ? field("Свой вариант вопроса (необязательно)")
      : field("Открытый вопрос", "", "Что нужно уточнить?")
    const saveError = signal("")
    const summary = analysis?.summary ?? "Реплики записаны вручную."
    let saved = false
    const reviewScreen = page([
      heading("Разбор встречи"),
      caption(analysis ? "Демонстрационный пример с готовым разбором."
        : "Автоматический анализ пока недоступен. Можно записать свой вопрос."),
      ...(generatedQuestion ? [UIColumn(
        caption("Стоит уточнить"),
        UIText(generatedQuestion).style({ fontSize: 24, fontWeight: 700 }),
      ).style({ bgColor: ink.annotation, p: 16, gap: 6 })] : []),
      quote(a, "Первый участник"),
      quote(b, "Второй участник"),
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
        Router.replace(showEntry(entry))
      }, true).named("save-meeting"),
      UIText(() => saveError.value).style({ color: ink.danger, fontSize: 14 }),
    ], () => Router.pop())
    Router.push(reviewScreen)
  }

  return page([
    heading("Новая встреча"),
    caption("Добавьте две реплики. Запись заметки хранится на этом устройстве."),
    first.node,
    second.node,
    action("Открыть разбор", review, true).named("open-review"),
    UIText(() => feedback.value).style({ color: ink.danger, fontSize: 14 }),
    caption("Демонстрационные диалоги"),
    ...examples.map((example, index) => action(example.title, () => {
      first.input.value = example.lines[0]
      second.input.value = example.lines[1]
      first.input.blur()
      second.input.blur()
      feedback.value = ""
      selectedExample.value = "Подставлен пример «" + example.title + "»."
    }).named("example-" + index)),
    UIText(() => selectedExample.value).style({ color: ink.textMuted, fontSize: 14 }),
  ], () => Router.pop())
}

Router.init(page([
  heading("Встречи"),
  action("Новая встреча", () => Router.push(compose()), true).named("new-meeting"),
  ...(historyReadable ? [] : [caption("Не удалось открыть локальную историю.")]),
  UIColumn(() => {
    const entries = history.value
    return entries.length ? entries.map(entry => UIButton(UIColumn(
      caption(entry.date),
      UIText(entry.title).style({ fontSize: 19, fontWeight: 700 }),
      ...(entry.question ? [caption(entry.question)] : []),
    ).style({ gap: 5, flexGrow: 1 })).style({
      minHeight: 56, p: 14, bgColor: ink.surface, borderRadius: 8,
      border: "1px solid " + ink.border, $pressed: { opacity: 0.7 },
    }).onClick(() => Router.push(showEntry(entry))).named("history-" + entry.id)) : historyReadable
      ? [caption("Здесь появятся сохранённые протоколы.")]
      : []
  }).style({ gap: 10 }),
]))
