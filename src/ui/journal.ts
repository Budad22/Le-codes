import { isOpenQuestion, loadHistory, persistHistory } from "../meeting/history"
import type { Entry, Journal } from "../meeting/history"
import { action, caption, demoRow, field, heading, ink, page, questionNote, quote, sectionTitle } from "./notebook"

const journal = signal<Journal>({ entries: [], folders: [] })
let readable = true
try {
  journal.value = loadHistory()
} catch {
  readable = false
}

const folders = computed(() => {
  const { entries, folders } = journal.value
  const groups = new Map<string, Entry[]>([["", []], ...folders.map(folder => [folder, []] as [string, Entry[]])])
  for (const entry of entries) {
    const folder = entry.folder || ""
    const group = groups.get(folder)
    if (group) group.push(entry)
    else groups.set(folder, [entry])
  }
  return groups
})

const openQuestions = computed(() => journal.value.entries.filter(isOpenQuestion))
const inbox = "Входящие"
export const folderLabel = (folder?: string) =>
  !folder ? inbox : folder === inbox ? folder + " (пользовательская)" : folder
type EditMeeting = (entry: Entry) => void

function update(next: Journal) {
  if (!readable) throw new Error("Не удалось прочитать историю. Записи не перезаписаны.")
  try {
    persistHistory(next)
  } catch {
    throw new Error("Не удалось сохранить изменения. Попробуйте ещё раз.")
  }
  journal.value = next
}

export function saveMeeting(entry: Entry) {
  const current = journal.value
  const entries = current.entries.some(item => item.id === entry.id)
    ? current.entries.map(item => item.id === entry.id ? entry : item)
    : [entry, ...current.entries]
  const folders = entry.folder && !current.folders.includes(entry.folder)
    ? [...current.folders, entry.folder]
    : current.folders
  update({ entries, folders })
}

function journalRow(title: string, detail: string, click: () => void) {
  return UIButton(
    UIColumn(sectionTitle(title), caption(detail)).style({ gap: 4, flexGrow: 1, flexBasis: 0 }),
    UIText("›").style({ color: ink.accent, fontSize: 23 }),
  ).style({
    minHeight: 58, p: 13, gap: 10, bgColor: ink.surface, borderRadius: 13,
    border: "1px solid " + ink.border, $pressed: { opacity: 0.72, duration: 110 },
  }).onClick(click)
}

export function chooseFolder(select?: (folder?: string) => void) {
  const name = UIInput().style({
    height: 48, px: 12, fontSize: 16, placeholder: "Например, Проект «Маяк»", enterKey: "done",
    bgColor: ink.surface, border: "1px solid " + ink.border, borderRadius: 12, maxLength: 60,
    $focused: { borderColor: ink.accent },
  }).named("folder-name")
  const error = signal("")
  function apply(folder?: string) {
    try {
      if (select) select(folder)
      else if (folder && !journal.value.folders.includes(folder)) {
        update({ ...journal.value, folders: [...journal.value.folders, folder] })
      }
    } catch (cause) {
      error.value = cause instanceof Error ? cause.message : "Не удалось выбрать папку."
      return
    }
    name.blur()
    Router.pop()
  }
  const names = [...journal.value.folders].sort((left, right) => left.localeCompare(right))
  function useName() {
    const value = name.value.trim().replace(/\s+/g, " ")
    if (!value || value.length > 60) {
      error.value = "Введите название папки длиной от 1 до 60 символов."
      return
    }
    if (value.toLowerCase() === folderLabel().toLowerCase()) {
      error.value = "«Входящие» — системная папка."
      return
    }
    const existing = names.find(folder => folder.toLowerCase() === value.toLowerCase())
    if (existing && !select) {
      error.value = "Папка с таким названием уже есть."
      return
    }
    apply(existing ?? value)
  }
  name.onSubmit(useName).onChange(() => { error.value = "" })
  Router.push(page([
    heading(select ? "Куда сохранить" : "Новая папка"),
    ...(select ? [
      demoRow(folderLabel(), () => apply()).named("choose-no-folder"),
      ...names.map((folder, i) => demoRow(folder, () => apply(folder)).named("choose-folder-" + i)),
    ] : []),
    sectionTitle("Название новой папки"),
    name,
    action(select ? "Использовать папку" : "Создать папку", useName).named("use-folder-name"),
    UIColumn(() => error.value ? [UIText(error.value).style({ color: ink.danger, fontSize: 14 })] : []),
  ], () => Router.pop()))
}

export function showEntry(entry: Entry, justSaved = false, edit?: EditMeeting, returnToFolder?: () => void) {
  const savedLabel = UIText("✓  Сохранено в журнале").style({
    color: ink.accent, fontWeight: 600, fontSize: 14,
  })
  const current = computed(() => journal.value.entries.find(item => item.id === entry.id) ?? entry)
  const back = returnToFolder ?? (() => justSaved ? Router.pop(0) : Router.pop())
  const screen = page([
    justSaved ? savedLabel : null,
    UIColumn(() => [heading(current.value.title)]),
    caption(entry.date),
    UIColumn(() => {
      const item = current.value
      if (!item.question) return []
      const note = item.note ? questionNote("Личное уточнение", item.note) : null
      const agreement = item.agreement
      return [
        isOpenQuestion(item)
          ? questionNote("Открытый вопрос", item.question)
          : questionNote("Подтверждено обоими", agreement?.answer ?? ""),
        note,
        demoRow("Уточнения и подтверждения", () => Router.push(showDecisions(current.value)))
          .named("edit-decisions"),
      ]
    }).style({ gap: 10 }),
    UIColumn(() => {
      const item = current.value
      return [
        caption(item.summary),
        item.quotes[0] ? quote(item.quotes[0], 1, item.speakers?.[0]) : null,
        item.quotes[1] ? quote(item.quotes[1], 2, item.speakers?.[1]) : null,
      ]
    }).style({ gap: 8 }),
    edit ? demoRow("Редактировать реплики", () => edit(current.value)).named("edit-transcript") : null,
    UIColumn(() => [demoRow("Папка: " + folderLabel(current.value.folder), () => chooseFolder(selected => {
      if (selected !== current.value.folder) saveMeeting({ ...current.value, folder: selected })
    })).named("move-meeting")]),
    action(returnToFolder ? "К папке" : justSaved ? "К встречам" : "Назад к списку", back)
      .named("back-to-meetings"),
  ], back)
  return justSaved ? screen.onOpen(() => {
    savedLabel.animateFrom({ opacity: 0.25, duration: 180 })
  }) : screen
}

function showDecisions(entry: Entry) {
  const note = field("Личное уточнение", "Ваша заметка", true)
  const shared = field("Общий ответ", "Что подтвердили участники?", true)
  const error = signal("")
  const confirmed = signal<[boolean, boolean]>(entry.agreement?.confirmed ?? [false, false])
  note.input.value = entry.note ?? ""
  shared.input.value = entry.agreement?.answer ?? ""
  note.input.named("personal-note")
  shared.input.named("shared-answer")
  shared.input.onChange(() => { confirmed.value = [false, false] })
  return page([
    heading("Уточнения"),
    caption(entry.question),
    note.node,
    shared.node,
    caption("Каждый подтверждает общий ответ за себя. Любая правка снимает подтверждения."),
    UIColumn(() => ([0, 1] as const).map(i => {
      const name = entry.speakers?.[i] || (i === 0 ? "Первый участник" : "Второй участник")
      return demoRow(name + (confirmed.value[i] ? " · подтверждено" : " · подтвердить"), () => {
        if (!shared.input.value.trim()) {
          error.value = "Сначала запишите общий ответ."
          return
        }
        const approvals: [boolean, boolean] = [...confirmed.value]
        approvals[i] = !approvals[i]
        confirmed.value = approvals
        error.value = ""
      }).named("confirm-speaker-" + i)
    })),
    action("Сохранить уточнения", () => {
      const answer = shared.input.value.trim()
      try {
        saveMeeting({ ...entry, note: note.input.value.trim(),
          agreement: answer ? { answer, confirmed: confirmed.value } : undefined })
        note.input.blur()
        shared.input.blur()
        Router.pop()
      } catch (cause) {
        error.value = cause instanceof Error ? cause.message : "Не удалось сохранить уточнения."
      }
    }).named("save-decisions"),
    UIColumn(() => error.value ? [caption(error.value)] : []),
  ], () => Router.pop())
}

function showFolder(folder: string, edit: EditMeeting, create: (folder: string) => void) {
  return page([
    heading(folderLabel(folder)),
    action("Новая встреча", () => create(folder)).named("new-meeting-in-folder"),
    UIColumn(() => {
      const group = folders.value.get(folder) ?? []
      return [
        demoRow("Открытые вопросы: " + group.filter(isOpenQuestion).length,
          () => Router.push(showOpenQuestions(edit, folder))).named("folder-questions"),
        ...(group.length ? group.map(entry => journalRow(
          entry.title, entry.date, () => Router.push(showEntry(entry, false, edit)),
        ).named("folder-entry")) : [caption("В этой папке пока нет встреч.")]),
      ]
    }).style({ gap: 8 }),
  ], () => Router.pop())
}

function showOpenQuestions(edit: EditMeeting, folder?: string) {
  return page([
    heading("Открытые вопросы", 34),
    folder !== undefined ? caption(folderLabel(folder)) : null,
    UIColumn(() => {
      const groups = [...folders.value].filter(([key]) => folder === undefined || key === folder)
      const sections = groups.flatMap(([key, group]) => {
        const questions = group.filter(isOpenQuestion)
        return questions.length ? [UIColumn(
          sectionTitle(folderLabel(key)),
          ...questions.map(entry => journalRow(entry.question, entry.title,
            () => Router.push(showEntry(entry, false, edit))).named("open-question-entry")),
        ).style({ gap: 8 })] : []
      })
      return sections.length ? sections : [caption(readable
        ? "Здесь пока нет открытых вопросов."
        : "Не удалось открыть историю встреч.")]
    }).style({ gap: 16 }),
  ], () => Router.pop())
}

export function journalSections(edit: EditMeeting, create: (folder: string) => void) {
  return [
    UIColumn(() => [journalRow("Открытые вопросы", "Вопросов: " + openQuestions.value.length,
      () => Router.push(showOpenQuestions(edit)),
    ).named("open-questions")]),
    sectionTitle("Папки с репликами"),
    demoRow("Новая папка", () => chooseFolder()).named("new-folder"),
    UIColumn(() => readable ? [...folders.value].map(([folder, group]) => journalRow(
      folderLabel(folder), "Встреч: " + group.length, () => Router.push(showFolder(folder, edit, create)),
    ).named(folder ? "journal-folder" : "unfiled-folder")) : [caption(
      "Не удалось открыть локальную историю.",
    )]).style({ gap: 8 }),
  ]
}
