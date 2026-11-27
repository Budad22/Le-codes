import { loadHistory, persistHistory } from "../meeting/history"
import type { Entry, Journal } from "../meeting/history"
import { isOpenQuestion } from "../meeting/dialogue"
import type { Question } from "../meeting/dialogue"
import { messageSelection, smallButton, speakerName, timeline } from "./dialogue"
import { action, caption, demoRow, field, frame, heading, ink, page, sectionTitle } from "./notebook"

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

const openCount = (entries: Entry[]) => entries.reduce((count, entry) =>
  count + entry.questions.filter(isOpenQuestion).length, 0)
const openQuestions = computed(() => openCount(journal.value.entries))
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

export function showEntry(entry: Entry, justSaved = false, edit?: EditMeeting,
  returnToFolder?: () => void, startAt?: Question) {
  const current = computed(() => journal.value.entries.find(item => item.id === entry.id) ?? entry)
  const selection = messageSelection(() => current.value.messages, (text, turnIds) => {
    const item = current.value
    let sequence = item.questions.length + 1
    while (item.questions.some(question => question.id === "linked-" + sequence)) sequence++
    saveMeeting({ ...item, questions: [...item.questions, { id: "linked-" + sequence, text, turnIds }] })
  })
  const exit = returnToFolder ?? (() => justSaved ? Router.pop(0) : Router.pop())
  const back = () => { if (selection.isActive()) selection.clear(); else exit() }
  return frame(UIColumn(
    UIColumn(
      UIText(() => current.value.title).style({ fontSize: 22, fontWeight: 600, lineClamp: 2 }),
      UIText(() => entry.date + " · " + folderLabel(current.value.folder))
        .style({ fontSize: 13, color: ink.textMuted, lineClamp: 1 }),
    ).style({ px: 16, pt: 12, pb: 6, gap: 4 }),
    selection.toolbar,
    timeline(() => current.value, {
      startAt,
      selection,
      editQuestion: question => Router.push(showDecisions(current.value, question)),
    }).node,
    UIRow(
      edit ? smallButton("Править", () => edit(current.value)).named("edit-transcript") : null,
      selection.button,
      smallButton("Папка", () => chooseFolder(selected => {
        if (selected !== current.value.folder) saveMeeting({ ...current.value, folder: selected })
      })).named("move-meeting"),
      UIColumn(() => current.value.summary ? [smallButton("Итог", () => Router.push(page([
        heading("Итог"),
        caption(current.value.summary),
      ], () => Router.pop())))] : []),
      smallButton(returnToFolder ? "К папке" : "Готово", back).named("back-to-meetings"),
    ).style({ px: 12, pt: 6, pb: "comfort-bottom", gap: 4, flexWrap: "wrap",
      display: () => selection.isActive() ? "none" : "flex",
      borderTop: "1px solid " + ink.border }),
  ).style({ flexGrow: 1, flexShrink: 1 }), back)
}

function showDecisions(entry: Entry, question: Question) {
  const note = field("Заметка", "", true)
  const shared = field("Ответ", "", true)
  const error = signal("")
  const confirmed = signal<[boolean, boolean]>(question.agreement?.confirmed ?? [false, false])
  note.input.value = question.note ?? ""
  shared.input.value = question.agreement?.answer ?? ""
  note.input.named("personal-note")
  shared.input.named("shared-answer")
  shared.input.onChange(() => { confirmed.value = [false, false] })
  return page([
    heading("Вопрос"),
    caption(question.text),
    note.node,
    shared.node,
    UIColumn(() => ([0, 1] as const).map(i => {
      const name = speakerName(i, entry.speakers)
      return demoRow(name + (confirmed.value[i] ? " · подтверждено" : " · подтвердить"), () => {
        if (!shared.input.value.trim()) {
          error.value = "Сначала добавьте ответ."
          return
        }
        const approvals: [boolean, boolean] = [...confirmed.value]
        approvals[i] = !approvals[i]
        confirmed.value = approvals
        error.value = ""
      }).named("confirm-speaker-" + i)
    })),
    action("Сохранить", () => {
      const answer = shared.input.value.trim()
      try {
        saveMeeting({ ...entry, questions: entry.questions.map(item => item.id === question.id
          ? { ...item, note: note.input.value.trim(),
            agreement: answer ? { answer, confirmed: confirmed.value } : undefined } : item) })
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
        demoRow("Вопросы · " + openCount(group),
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
        const questions = group.flatMap(entry => entry.questions.filter(isOpenQuestion)
          .map(question => ({ entry, question })))
        return questions.length ? [UIColumn(
          sectionTitle(folderLabel(key)),
          ...questions.map(({ entry, question }) => journalRow(question.text, entry.title,
            () => Router.push(showEntry(entry, false, edit, undefined, question))).named("open-question-entry")),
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
    UIColumn(() => [journalRow("Открытые вопросы", String(openQuestions.value),
      () => Router.push(showOpenQuestions(edit)),
    ).named("open-questions")]),
    sectionTitle("Папки"),
    demoRow("Новая папка", () => chooseFolder()).named("new-folder"),
    UIColumn(() => readable ? [...folders.value].map(([folder, group]) => journalRow(
      folderLabel(folder), "Встреч: " + group.length, () => Router.push(showFolder(folder, edit, create)),
    ).named(folder ? "journal-folder" : "unfiled-folder")) : [caption(
      "Не удалось открыть локальную историю.",
    )]).style({ gap: 8 }),
  ]
}
