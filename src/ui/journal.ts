import { protocolScreen } from "./protocol"
import { openAsrSettings } from "./transcription-settings"
import { openHearingServerSettings } from "./analysis-settings"
import { audioFiles } from "./audio-files"
import { modelRecapVersion } from "../meeting/recap"
import type { ModelReview } from "../meeting/recap"
import { removeMeetingAudio } from "../meeting/audio-attachments"
import { exampleRecording } from "../meeting/examples"
import { loadHistory, persistHistory } from "../meeting/history"
import type { Entry, Journal } from "../meeting/history"
import { dialogueForReview, isOpenQuestion, nextOpenQuestion, removeDialogueMessages, updateDialogueMessage } from "../meeting/dialogue"
import { analyzeHearingLocally, hearingSummaryVersion, reconcileReviewQuestions, refreshChatQuestions } from "../meeting/hearing-review"
import type { Message, Question } from "../meeting/dialogue"
import { meetingTabs, messageSelection, openAnswer, openMessageEditor, questionCard, questionFilter, smallButton, timeline } from "./dialogue"
import { action, caption, demoRow, frame, heading, ink, page, sectionTitle } from "./notebook"

const journal = signal<Journal>({ entries: [], folders: [] })
let historyStatus: "ready" | "damaged" | "unavailable" = "ready"
try {
  const saved = loadHistory()
  journal.value = saved.journal
  if (saved.damaged) historyStatus = "damaged"
} catch {
  historyStatus = "unavailable"
}
export const historyWritable = () => historyStatus === "ready"

const folders = computed(() => {
  const { entries, folders } = journal.value
  const groups = new Map<string, Entry[]>([["", []], ...folders.map(folder => [folder, []] as [string, Entry[]])])
  for (const entry of entries) {
    for (const folder of entry.folders.length ? entry.folders : [""]) {
      const group = groups.get(folder)
      if (group) group.push(entry)
      else groups.set(folder, [entry])
    }
  }
  return groups
})

const openCount = (entries: Entry[]) => entries.reduce((count, entry) =>
  count + entry.questions.filter(isOpenQuestion).length, 0)
const openQuestions = computed(() => openCount(journal.value.entries))
const inbox = "Без папки"
export const folderLabel = (folder?: string) =>
  !folder ? inbox : folder === inbox ? folder + " (пользовательская)" : folder
export const folderLabels = (names: string[]) => names.length ? names.map(folderLabel).join(", ") : inbox
type EditMeeting = (entry: Entry) => void

export function existingFolder(name: string) {
  return journal.value.folders.find(folder => folder.toLowerCase() === name.toLowerCase())
}

function update(next: Journal) {
  if (!historyWritable()) throw new Error("История доступна только для чтения.")
  try {
    persistHistory(next)
  } catch {
    throw new Error("Не удалось сохранить изменения. Попробуйте ещё раз.")
  }
  const ids = new Set(next.entries.map(entry => entry.id))
  for (const entry of journal.value.entries) {
    if (!ids.has(entry.id)) void removeMeetingAudio(entry.id).catch(() => toast("Не удалось очистить аудиофайлы."))
  }
  journal.value = next
}

export function saveMeeting(entry: Entry) {
  const current = journal.value
  const entries = current.entries.some(item => item.id === entry.id)
    ? current.entries.map(item => item.id === entry.id ? entry : item)
    : [entry, ...current.entries]
  const folders = [...new Set([...current.folders, ...entry.folders])]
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

function editAnswer(entryId: string, question: Question) {
  const saved = journal.value.entries.find(item => item.id === entryId)
  if (!saved) return
  openAnswer(question, answer => {
    const current = journal.value.entries.find(item => item.id === entryId)
    if (!current) throw new Error("Meeting not found")
    saveMeeting({ ...current, questions: current.questions.map(item => item.id === answer.id ? answer : item) })
  }, {
    messages: saved.messages, names: saved.speakers,
    next: nextOpenQuestion(saved.questions, question.id) ? () => {
      const current = journal.value.entries.find(item => item.id === entryId)
      const next = current && nextOpenQuestion(current.questions, question.id)
      if (next) editAnswer(entryId, next)
    } : undefined,
  })
}

function deleteButton(text: string, click: () => void, fontSize = 14) {
  return UIButton(UIText(text).style({ color: ink.danger, fontSize, fontWeight: 600 }))
    .style({ minHeight: 44, px: 10, py: 4, borderRadius: 10, bgColor: ink.surface,
      $pressed: { opacity: 0.65 } }).onClick(click)
}

function confirmDeletion(title: string, detail: string, remove: () => void,
  { withMeetings, clearContents }: { withMeetings?: () => void; clearContents?: boolean } = {}) {
  const error = signal("")
  function confirm(removeItems: () => void) {
    try { removeItems() }
    catch { error.value = "Не удалось удалить."; return }
    if (clearContents) Router.pop()
    else Router.pop(-2)
  }
  Router.push(page([
    heading(title, 31),
    caption(detail),
    action(clearContents ? "Очистить" : withMeetings ? "Удалить только папку" : "Удалить", () => confirm(remove))
      .style({ bgColor: withMeetings ? ink.accent : ink.danger }).named("confirm-delete"),
    withMeetings ? UIColumn(
      caption("При удалении вместе с папкой заседания и их вопросы исчезнут и из других папок."),
      action("Удалить папку и заседания", () => confirm(withMeetings))
        .style({ bgColor: ink.danger }).named("delete-with-meetings"),
    ).style({ gap: 8 }) : null,
    smallButton("Отмена", () => Router.pop()).named("cancel-delete"),
    UIColumn(() => error.value ? [caption(error.value)] : []),
  ], () => Router.pop()))
}

export function chooseFolders(select?: (folders: string[]) => void, initial: string[] = []) {
  const name = UIInput().style({
    height: 48, px: 12, fontSize: 16, placeholder: "Например, Проект «Маяк»", enterKey: "done",
    bgColor: ink.surface, border: "1px solid " + ink.fieldBorder, borderRadius: 12, maxLength: 60,
    $focused: { borderColor: ink.accent },
  }).named("folder-name")
  const error = signal("")
  const selected = signal<ReadonlySet<string>>(new Set(initial))
  const names = computed(() => [...journal.value.folders].sort((left, right) => left.localeCompare(right)))
  function toggle(folder: string) {
    const next = new Set(selected.value)
    if (next.has(folder)) next.delete(folder)
    else next.add(folder)
    selected.value = next
  }
  function apply() {
    try {
      select?.([...selected.value])
    } catch (cause) {
      error.value = cause instanceof Error ? cause.message : "Не удалось выбрать папку."
      return
    }
    name.blur()
    Router.pop()
  }
  function useName() {
    const value = name.value.trim().replace(/\s+/g, " ")
    if (!value || value.length > 60) {
      error.value = "Введите название папки длиной от 1 до 60 символов."
      return
    }
    if (value.toLowerCase() === folderLabel().toLowerCase()) {
      error.value = "Название «Без папки» уже используется."
      return
    }
    if (existingFolder(value)) {
      error.value = "Папка с таким названием уже есть."
      return
    }
    try {
      update({ ...journal.value, folders: [...journal.value.folders, value] })
    } catch (cause) {
      error.value = cause instanceof Error ? cause.message : "Не удалось создать папку."
      return
    }
    if (select) {
      toggle(value)
      name.value = ""
      name.blur()
      error.value = ""
    } else apply()
  }
  name.onSubmit(useName).onChange(() => { error.value = "" })
  Router.push(page([
    heading(select ? "Папки заседания" : "Новая папка"),
    ...(select ? [
      caption("Отметьте нужные папки."),
      UIColumn(() => names.value.map((folder, i) => smallButton(
        () => (selected.value.has(folder) ? "✓  " : "○  ") + folderLabel(folder),
        () => toggle(folder), () => selected.value.has(folder),
      ).style({ justifyContent: "flex-start" }).named("choose-folder-" + i))).style({ gap: 6 }),
      action("Готово", apply).named("apply-folders"),
    ] : []),
    sectionTitle("Название новой папки"),
    name,
    (select ? smallButton("Создать папку", useName) : action("Создать папку", useName)).named("use-folder-name"),
    UIColumn(() => error.value ? [UIText(error.value).style({ color: ink.danger, fontSize: 14 })] : []),
  ], () => Router.pop()))
}

function showSavedAudio(entry: Entry) {
  const files = audioFiles(entry.id, () => entry.audioName, () => exampleRecording(entry.exampleAudioId))
  Router.push(page([
    heading("Аудиофайлы"),
    files.createView(),
  ], () => Router.pop()).onOpen(() => { void files.refresh() }).onClose(files.stop))
}

function showEntry(entry: Entry, edit: EditMeeting, startAt?: Question) {
  const fontSize = 13
  const current = computed(() => journal.value.entries.find(item => item.id === entry.id) ?? entry)
  const more = signal(false)
  function saveDialogue(next: Pick<Entry, "messages" | "questions">) {
    const item = current.value
    const questions = refreshChatQuestions(next.messages, next.questions)
    try { saveMeeting({ ...item, ...next, questions, summary: "", summaryPoints: undefined, summaryVersion: undefined, analysisOrigin: undefined, revision: (item.revision ?? 1) + 1 }) }
    catch { return false }
    return true
  }
  function removeMessages(ids: string[]) {
    const { messages, questions } = current.value
    return saveDialogue(removeDialogueMessages(messages, questions, ids))
  }
  function editMessage(message: Message) {
    more.value = false
    openMessageEditor(message, current.value.speakers, updated => {
      const { messages, questions } = current.value
      return saveDialogue(updateDialogueMessage(messages, questions, updated))
    })
  }
  const selection = messageSelection(() => current.value.messages, (text, turnIds) => {
    const item = current.value
    let sequence = item.questions.length + 1
    while (item.questions.some(question => question.id === "linked-" + sequence)) sequence++
    saveMeeting({ ...item, questions: [...item.questions, { id: "linked-" + sequence, text, turnIds }] })
  }, () => { more.value = false }, removeMessages)
  const writable = historyWritable()
  const answer = writable ? (question: Question) => editAnswer(entry.id, question) : undefined
  const chat = timeline(() => current.value, {
    startAt, selection: writable ? selection : undefined, editMessage: writable ? editMessage : undefined, editQuestion: answer,
  })
  const tabs = meetingTabs(chat, () => current.value.questions, answer, () => {
    more.value = false
    if (selection.isActive()) selection.clear()
  })
  const back = () => {
    if (selection.isActive()) selection.clear()
    else if (more.value) more.value = false
    else if (!tabs.back(!startAt)) Router.pop()
  }

  function openProtocol() {
    more.value = false
    const item = current.value
    function withReview(item: Entry, review: ModelReview, version: number) {
      let sequence = item.questions.length
      const nextId = () => {
        let id = "review-" + (++sequence)
        while (item.questions.some(question => question.id === id)) id = "review-" + (++sequence)
        return id
      }
      const questions = reconcileReviewQuestions(review, item.messages, item.questions, nextId)
      try { saveMeeting({ ...item, questions, summary: review.summary, summaryPoints: review.summaryPoints, summaryVersion: version }) }
      catch { toast("Не удалось сохранить протокол.") }
    }
    if (historyWritable() && item.summaryVersion !== hearingSummaryVersion && item.summaryVersion !== modelRecapVersion && item.messages.length) {
      withReview(item, analyzeHearingLocally(dialogueForReview(item.messages), item.revision ?? 1), hearingSummaryVersion)
    }
    Router.push(protocolScreen(() => current.value, answer, review => {
      const latest = journal.value.entries.find(saved => saved.id === entry.id)
      if (!latest || !historyWritable()) return
      withReview(latest, review, modelRecapVersion)
    }, (questions, checkedOrigin) => {
      const latest = journal.value.entries.find(saved => saved.id === entry.id)
      if (!latest) return false
      try { saveMeeting({ ...latest, questions, analysisOrigin: checkedOrigin ?? latest.analysisOrigin }); return true }
      catch { return false }
    }))
  }

  const toolbarButton = { flexGrow: 1, flexShrink: 0, px: 4 } as const
  const held = signal("")
  function navigationButton(label: string, open: () => void) {
    const release = () => { if (held.value === label) held.value = "" }
    return smallButton(label, () => {
      release()
      more.value = false
      open()
    }, () => held.value === label, fontSize).style(toolbarButton).onTouchStart(event => {
      held.value = label
      event.track({ claim: false, onEnd: release, onCancel: release })
    })
  }
  return frame(UIColumn(
    UIColumn(
      UIRow(
        UIColumn(
          UIText(() => current.value.title).style({
            fontSize: 22, fontWeight: 600, lineClamp: 2, $landscape: { fontSize: 19, lineClamp: 1 },
          }),
          UIText(() => entry.date + " · " + folderLabels(current.value.folders))
            .style({ fontSize: 13, color: ink.textMuted, lineClamp: 1 }),
        ).style({ flexGrow: 1, flexBasis: 0, gap: 4, minWidth: 0 }),
        smallButton("Аудиофайлы", () => showSavedAudio(current.value), undefined, fontSize).named("saved-audio"),
      ).style({
        px: 16, pt: 12, pb: 6, gap: 5, alignItems: "center",
        $landscape: { flexGrow: 2, flexBasis: 0, px: 0, py: 0, minWidth: 0 },
      }),
      tabs.bar.style({
        display: () => selection.isActive() ? "none" : "flex",
        $landscape: { flexGrow: 1, flexBasis: 0, px: 0, pb: 0 },
      }),
    ).style({ $landscape: { flexDirection: "row", px: 12, pt: 5, pb: 4, gap: 8 } }),
    selection.toolbar,
    tabs.pager,
    UIScrollable(UIColumn(
      demoRow("Папки заседания", () => {
        more.value = false
        chooseFolders(selected => {
          saveMeeting({ ...current.value, folders: selected })
        }, current.value.folders)
      }).named("move-meeting"),
      demoRow("Сервер расшифровки", () => {
        more.value = false
        void openAsrSettings()
      }).named("saved-asr-settings"),
      demoRow("Сервер разбора", () => {
        more.value = false
        void openHearingServerSettings()
      }).named("saved-hearing-server-settings"),
      deleteButton("Удалить заседание", () => {
        more.value = false
        confirmDeletion(
          "Удалить заседание?",
          "«" + current.value.title + "» исчезнет из всех папок вместе с её репликами и вопросами.",
          () => update({ ...journal.value, entries: journal.value.entries.filter(item => item.id !== entry.id) }),
        )
      }).style({ justifyContent: "flex-start" }).named("delete-meeting"),
    ).style({ px: 12, py: 4 })).style({ mx: 12, mb: 6, maxHeight: 210, flexShrink: 1,
      borderRadius: 12, bgColor: ink.surface, $landscape: { maxHeight: 144 },
      border: "1px solid " + ink.border,
      display: () => more.value && !selection.isActive() && !tabs.questionsOpen() ? "flex" : "none" }),
    UIRow(
      writable ? navigationButton("Править", () => edit(current.value)).named("edit-transcript") : null,
      navigationButton("Протокол", openProtocol).named("saved-protocol"),
      writable ? smallButton("Ещё", () => { more.value = !more.value }, () => more.value, fontSize)
        .style(toolbarButton).named("saved-meeting-more") : null,
    ).style({ px: 8, pt: 7, pb: "comfort-bottom", gap: 4,
      display: () => selection.isActive() || tabs.questionsOpen() ? "none" : "flex",
      borderTop: "1px solid " + ink.border, $landscape: { pb: "max(safe-bottom, 6px)" } }),
  ).style({ flexGrow: 1, flexShrink: 1, flexBasis: 0 }), back,
  () => startAt || tabs.fromQuestion() ? "К вопросам" : tabs.questionsOpen() ? "К диалогу" : "Назад")
}

function showFolder(folder: string, edit: EditMeeting, create: (folder: string) => void) {
  const hasMeetings = () => Boolean(folders.value.get(folder)?.length)
  function removeFolder(withMeetings: boolean) {
    const current = journal.value
    update({
      folders: current.folders.filter(name => name !== folder),
      entries: withMeetings
        ? current.entries.filter(entry => !entry.folders.includes(folder))
        : current.entries.map(entry => entry.folders.includes(folder)
          ? { ...entry, folders: entry.folders.filter(name => name !== folder) } : entry),
    })
  }
  return page([
    heading(folderLabel(folder)),
    historyWritable() ? action("Новое заседание", () => create(folder)).named("new-meeting-in-folder") : null,
    UIColumn(() => {
      const group = folders.value.get(folder) ?? []
      return [
        demoRow("Вопросы · " + openCount(group),
          () => Router.push(showOpenQuestions(edit, folder))).named("folder-questions"),
        ...(group.length ? group.map(entry => journalRow(
          entry.title, entry.date, () => Router.push(showEntry(entry, edit)),
        ).named("folder-entry")) : [caption("В этой папке пока нет заседаний.")]),
      ]
    }).style({ gap: 8 }),
    folder && historyWritable() ? deleteButton("Удалить папку", () => {
      confirmDeletion(
        "Удалить папку?",
        hasMeetings() ? "Если удалить только папку, заседания останутся в журнале." : "«" + folder + "»",
        () => removeFolder(false),
        { withMeetings: hasMeetings() ? () => removeFolder(true) : undefined },
      )
    }).named("delete-folder") : null,
    !folder && historyWritable() ? deleteButton("Очистить", () => {
      if (!hasMeetings()) return
      confirmDeletion(
        "Очистить «Без папки»?",
        "Все заседания из этого раздела будут удалены вместе с репликами, вопросами и прикреплёнными файлами.",
        () => update({ ...journal.value, entries: journal.value.entries.filter(entry => entry.folders.length > 0) }),
        { clearContents: true },
      )
    }).named("clear-unfiled").style({
      opacity: () => hasMeetings() ? 1 : 0.45, pointerEvents: () => hasMeetings() ? "all" : "none",
    }) : null,
  ], () => Router.pop())
}

function showOpenQuestions(edit: EditMeeting, folder?: string) {
  const filter = questionFilter()
  const list = UIColumn(() => {
    const open = filter.isOpen()
    const groups = [...folders.value].filter(([key]) => folder === undefined || key === folder)
    const sections = groups.flatMap(([key, group]) => {
      const questions = group.flatMap(entry => entry.questions.filter(question => isOpenQuestion(question) === open)
        .map(question => ({ entry, question })))
      return questions.length ? [UIColumn(
        folder === undefined ? sectionTitle(folderLabel(key)) : null,
        ...questions.map(({ entry, question }) => questionCard(
          question, () => Router.push(showEntry(entry, edit, question)),
          historyWritable() ? () => editAnswer(entry.id, question) : undefined, {
            context: entry.title,
            sourceName: open ? "open-question-entry" : "solved-question-entry",
            editName: open ? "answer-open-question" : "answer-solved-question",
          },
        )),
      ).style({ gap: 12 })] : []
    })
    return sections.length ? sections : [caption(historyStatus !== "unavailable"
      ? (open ? "Открытых вопросов нет." : "Решённых вопросов нет.")
      : "Не удалось открыть историю заседаний.")]
  }).style({ gap: 16, px: "comfort-x", pt: 12, pb: "comfort-bottom" })
  return frame(UIColumn(
    UIColumn(
      heading("Вопросы", 34),
      folder !== undefined ? caption(folderLabel(folder)) : null,
      filter.bar,
    ).style({ px: "comfort-x", pt: 14, gap: 8 }),
    UIScrollable(list).style({ flexGrow: 1, flexShrink: 1 }).named("questions-list"),
  ).style({ flexGrow: 1, flexShrink: 1 }), () => Router.pop())
}

export function journalSections(edit: EditMeeting, create: (folder: string) => void) {
  return [
    UIColumn(() => [journalRow("Открытые вопросы", String(openQuestions.value),
      () => Router.push(showOpenQuestions(edit)),
    ).named("open-questions")]),
    sectionTitle("Папки"),
    historyWritable() ? demoRow("Новая папка", () => chooseFolders()).named("new-folder") : caption(
      historyStatus === "damaged" ? "Часть записей повреждена. Доступные заседания можно открыть для чтения."
        : "Не удалось открыть локальную историю.",
    ),
    UIColumn(() => historyStatus !== "unavailable" ? [...folders.value].map(([folder, group], index) => journalRow(
      folderLabel(folder), "Заседаний: " + group.length, () => Router.push(showFolder(folder, edit, create)),
    ).named(folder ? "journal-folder-" + index : "unfiled-folder")) : []).style({ gap: 8 }),
  ]
}
