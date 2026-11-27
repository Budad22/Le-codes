import { loadHistory, saveEntry } from "../meeting/history"
import type { Entry } from "../meeting/history"
import { action, caption, demoRow, heading, ink, page, questionNote, quote, sectionTitle } from "./notebook"

const entries = signal<Entry[]>([])
let readable = true
try {
  entries.value = loadHistory()
} catch {
  readable = false
}

const folders = computed(() => {
  const groups = new Map<string, Entry[]>()
  for (const entry of entries.value) {
    const folder = entry.folder || ""
    const group = groups.get(folder)
    if (group) group.push(entry)
    else groups.set(folder, [entry])
  }
  return groups
})

const openQuestions = computed(() => entries.value.filter(entry => entry.question.trim()))
export const folderLabel = (folder?: string) => folder || "Без папки"

export function saveMeeting(entry: Entry) {
  if (!readable) throw new Error("Не удалось прочитать историю. Записи не перезаписаны.")
  try {
    entries.value = saveEntry(entry, entries.value)
  } catch {
    throw new Error("Не удалось сохранить изменения. Попробуйте ещё раз.")
  }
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

export function chooseFolder(select: (folder?: string) => void) {
  const name = UIInput().style({
    height: 48, px: 12, fontSize: 16, placeholder: "Например, Проект «Маяк»", enterKey: "done",
    bgColor: ink.surface, border: "1px solid " + ink.border, borderRadius: 12, maxLength: 60,
    $focused: { borderColor: ink.accent },
  }).named("folder-name")
  const error = signal("")
  function apply(folder?: string) {
    try {
      select(folder)
    } catch (cause) {
      error.value = cause instanceof Error ? cause.message : "Не удалось выбрать папку."
      return
    }
    name.blur()
    Router.pop()
  }
  const names = [...folders.value.keys()].filter(Boolean).sort((left, right) => left.localeCompare(right))
  function useName() {
    const value = name.value.trim().replace(/\s+/g, " ")
    if (!value || value.length > 60) {
      error.value = "Введите название папки длиной от 1 до 60 символов."
      return
    }
    if (value.toLowerCase() === folderLabel().toLowerCase()) {
      error.value = "«Без папки» уже есть в списке."
      return
    }
    apply(names.find(folder => folder.toLowerCase() === value.toLowerCase()) ?? value)
  }
  name.onSubmit(useName).onChange(() => { error.value = "" })
  Router.push(page([
    heading("Куда сохранить"),
    demoRow(folderLabel(), () => apply()).named("choose-no-folder"),
    ...names.map((folder, i) => demoRow(folder, () => apply(folder)).named("choose-folder-" + i)),
    sectionTitle("Название новой папки"),
    name,
    action("Использовать папку", useName).named("use-folder-name"),
    UIColumn(() => error.value ? [UIText(error.value).style({ color: ink.danger, fontSize: 14 })] : []),
  ], () => Router.pop()))
}

export function showEntry(entry: Entry, justSaved = false) {
  const savedLabel = UIText("✓  Сохранено в журнале").style({
    color: ink.accent, fontWeight: 600, fontSize: 14,
  })
  const folder = signal(entry.folder)
  const back = () => justSaved ? Router.pop(0) : Router.pop()
  const screen = page([
    justSaved ? savedLabel : null,
    heading(entry.title),
    caption(entry.date),
    entry.question ? questionNote("Открытый вопрос", entry.question) : null,
    caption(entry.summary),
    quote(entry.quotes[0], 1),
    quote(entry.quotes[1], 2),
    UIColumn(() => [demoRow("Папка: " + folderLabel(folder.value), () => chooseFolder(selected => {
      if (selected === folder.value) return
      saveMeeting({ ...entry, folder: selected })
      folder.value = selected
    })).named("move-meeting")]),
    action(justSaved ? "К встречам" : "Назад к списку", back).named("back-to-meetings"),
  ], back)
  return justSaved ? screen.onOpen(() => {
    savedLabel.animateFrom({ opacity: 0.25, duration: 180 })
  }) : screen
}

function showFolder(folder: string) {
  return page([
    heading(folderLabel(folder)),
    UIColumn(() => {
      const group = folders.value.get(folder) ?? []
      return group.length ? group.map(entry => journalRow(
        entry.title, entry.date, () => Router.push(showEntry(entry)),
      ).named("folder-entry")) : [caption("В этой папке пока нет встреч.")]
    }).style({ gap: 8 }),
  ], () => Router.pop())
}

function showOpenQuestions() {
  return page([
    heading("Открытые вопросы", 34),
    UIColumn(() => openQuestions.value.length ? openQuestions.value.map(entry => journalRow(
      entry.question, entry.title + " · " + folderLabel(entry.folder), () => Router.push(showEntry(entry)),
    ).named("open-question-entry")) : [caption(readable
      ? "Здесь появятся открытые вопросы из сохранённых встреч."
      : "Не удалось открыть историю встреч.")]).style({ gap: 8 }),
  ], () => Router.pop())
}

export function journalSections() {
  return [
    UIColumn(() => [journalRow("Открытые вопросы", "Вопросов: " + openQuestions.value.length,
      () => Router.push(showOpenQuestions()),
    ).named("open-questions")]),
    sectionTitle("Папки с репликами"),
    UIColumn(() => folders.value.size ? [...folders.value].map(([folder, group]) => journalRow(
      folderLabel(folder), "Встреч: " + group.length, () => Router.push(showFolder(folder)),
    ).named(folder ? "journal-folder" : "unfiled-folder")) : [caption(readable
      ? "Папки появятся после сохранения первой встречи."
      : "Не удалось открыть локальную историю.")]).style({ gap: 8 }),
  ]
}
