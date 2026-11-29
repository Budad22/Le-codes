import { isOpenQuestion, questionAnswer } from "../meeting/dialogue"
import type { Message, Question, Speaker } from "../meeting/dialogue"
import { action, answerText, caption, field, heading, ink, messageField, page, readingText, sectionTitle } from "./notebook"

export const speakerName = (speaker: Speaker | null, names?: [string, string]) =>
  speaker === null ? "Без автора" : names?.[speaker] || (speaker === 0 ? "Участник 1" : "Участник 2")

export function smallButton(label: string | (() => string), click: () => void, active?: () => boolean,
  fontSize = 14) {
  return UIButton(UIText(label).style({ fontSize, fontWeight: 600, textWrap: "nowrap", lineClamp: 1, flexShrink: 1,
    color: active ? () => active() ? ink.accent : ink.text : ink.text }))
    .style({
      minHeight: 48, minWidth: 48, px: 10, py: 4, borderRadius: 10,
      bgColor: active ? () => active() ? ink.selection : ink.surface : ink.surface,
      $pressed: { opacity: 0.65, duration: 110 },
    }).onClick(click)
}

function answerButton(open: boolean, click: () => void) {
  return action(open ? "Ответить" : "Править ответ", click).style({
    minHeight: 48, borderRadius: 12, px: 14, alignSelf: "flex-start",
  })
}

export function questionCard(
  question: Question, source: () => void, edit: (() => void) | undefined,
  options: { sourceName: string; editName: string; context?: string; inline?: boolean },
) {
  const open = isOpenQuestion(question)
  const answer = questionAnswer(question)
  const content = UIColumn(
    options.context || options.inline ? UIText(options.context ?? (open ? "Уточнить" : "Решено")).style({
      fontSize: 13, lineHeight: "1.35em", fontWeight: 600, color: open ? ink.clay : ink.accent,
    }) : null,
    UIButton(
      UIText(question.text).style({
        fontSize: 19, lineHeight: "1.35em", fontWeight: 600, flexGrow: 1, flexBasis: 0, minWidth: 0,
      }),
      UIText("↑").style({ fontSize: 17, color: ink.accent }),
    ).style({ minHeight: 48, py: 3, gap: 8, alignItems: "center",
      justifyContent: "flex-start", $pressed: { opacity: 0.72 } }).onClick(source).named(options.sourceName),
    answer ? UIColumn(
      UIText(open ? "Последний ответ" : "Ответ").style({
        fontSize: 13, fontWeight: 600, color: ink.accent,
      }),
      answerText(answer).named("question-answer"),
    ).style({ gap: 3, px: 10, py: 9, borderRadius: 10, bgColor: ink.lavender }) : null,
  ).style({ gap: 5, $landscape: options.inline ? { flexGrow: 1, flexBasis: 0, minWidth: 0 } : {} })
  const editButton = edit ? answerButton(open, edit)
    .style({ mt: 4, $landscape: options.inline ? { mt: 0, alignSelf: "center" } : {} }).named(options.editName) : null
  return UIColumn(content, editButton).style({
    p: 14, gap: 5, borderRadius: 16,
    bgColor: options.inline && open ? ink.peach : ink.surface,
    border: "1px solid " + ink.border,
    $landscape: options.inline ? { flexDirection: "row", alignItems: "center", p: 8, gap: 10 } : {},
  })
}

export function openAnswer(question: Question, save: (question: Question) => void, options?: {
  messages: readonly Message[]
  names?: [string, string]
  next?: () => void
}) {
  const open = isOpenQuestion(question)
  const answer = field("Ответ", "О чём договорились?", true)
  const error = signal("")
  answer.input.style({ autofocus: true, minHeight: 92, maxHeight: 220, fontSize: 19, lineHeight: "1.5em" })
  answer.input.value = questionAnswer(question)
  answer.input.named("shared-answer")
  const audience = [...new Set(options?.messages
    .filter(message => message.speaker !== null && question.askTurnIds?.includes(message.id))
    .map(message => speakerName(message.speaker, options.names)) ?? [])]
  function apply(resolved: boolean, advance = false) {
    const text = answer.input.value.trim()
    if (resolved && !text) { error.value = "Добавьте ответ."; return }
    try { save({ ...question, answer: text, resolved, agreement: undefined }) }
    catch { error.value = "Не удалось сохранить."; return }
    answer.input.blur()
    Router.pop()
    if (advance && options?.next) setTimeout(options.next, 0)
  }
  Router.push(page([
    heading(open ? "Ответить" : "Править ответ", 31),
    readingText(question.text, 19),
    open && audience.length ? caption("Кому задать вопрос · " + audience.join(", ")) : null,
    answer.node,
    question.note ? caption(question.note) : null,
    action(open ? "Решить" : "Сохранить", () => apply(true)).named("save-decisions"),
    open && options?.next ? smallButton("Решить и дальше", () => apply(true, true)).named("save-and-next") : null,
    open ? null : smallButton("Снова уточнить", () => apply(false)).named("reopen-question"),
    UIColumn(() => error.value ? [caption(error.value)] : []),
  ], () => Router.pop()))
}

export function questionFilter() {
  const open = signal(true)
  const bar = UIRow(
    smallButton("Уточнить", () => { open.value = true }, () => open.value)
      .style({ flexGrow: 1, flexBasis: 0 }).named("filter-open"),
    smallButton("Решено", () => { open.value = false }, () => !open.value)
      .style({ flexGrow: 1, flexBasis: 0 }).named("filter-solved"),
  ).style({ gap: 4, p: 3, borderRadius: 13, bgColor: ink.surface })
  return { bar, isOpen: () => open.value }
}

export function meetingTabs(chat: ReturnType<typeof timeline>, read: () => Question[],
  answer?: (question: Question) => void, onQuestionsOpen?: () => void) {
  const questionsOpen = signal(false)
  const fromQuestion = signal(false)
  const filter = questionFilter()
  function showSource(question: Question) {
    fromQuestion.value = true
    pager.select(0)
    chat.jump(question)
  }
  const list = UIColumn(() => {
    const open = filter.isOpen()
    const items = read().filter(question => isOpenQuestion(question) === open)
    return items.length ? items.map(question => questionCard(
      question, () => showSource(question), answer ? () => answer(question) : undefined, {
        sourceName: open ? "open-question-source" : "solved-question-source",
        editName: open ? "answer-open-question" : "answer-solved-question",
      },
    )) : [caption(open ? "Открытых вопросов нет." : "Решённых вопросов нет.")]
  }).style({ gap: 12, px: 16, pt: 12, pb: "comfort-bottom" })
  const pager = UIPager(
    UIScreen(chat.node).style({ bgColor: ink.bg }),
    UIScreen(
      filter.bar.style({ mx: 16 }),
      UIScrollable(list).style({ flexGrow: 1, flexShrink: 1, flexBasis: 0 }).named("meeting-questions"),
    ).style({ bgColor: ink.bg }),
  ).style({ flexGrow: 1, flexShrink: 1, flexBasis: 0 })
    .onSelect(index => {
      questionsOpen.value = index === 1
      if (questionsOpen.value) {
        fromQuestion.value = false
        onQuestionsOpen?.()
      }
    })
  return {
    questionsOpen: () => questionsOpen.value,
    fromQuestion: () => fromQuestion.value,
    back(allowReturnToDialogue = true) {
      if (fromQuestion.value) { pager.select(1); return true }
      if (questionsOpen.value && allowReturnToDialogue) { pager.select(0); return true }
      return false
    },
    bar: UIRow(
      smallButton("Диалог", () => pager.select(0), () => !questionsOpen.value)
        .style({ flexGrow: 1, flexBasis: 0 }).named("dialogue-tab"),
      smallButton("Вопросы", () => pager.select(1), () => questionsOpen.value)
        .style({ flexGrow: 1, flexBasis: 0 }).named("questions-tab"),
    ).style({ px: 16, pb: 5, gap: 6 }),
    pager,
  }
}

export function messageSelection(
  read: () => Message[], addQuestion: (text: string, turnIds: string[]) => void,
  onStart?: () => void,
  remove?: (ids: string[]) => boolean,
) {
  const active = signal(false)
  const selected = signal<ReadonlySet<string>>(new Set())
  const isActive = () => active.value
  const has = (id: string) => selected.value.has(id)
  function clear() {
    active.value = false
    selected.value = new Set()
  }
  function toggle(id: string) {
    const next = new Set(selected.value)
    if (next.has(id)) next.delete(id)
    else next.add(id)
    selected.value = next
  }
  function start(id: string) {
    onStart?.()
    selected.value = new Set([id])
    active.value = true
  }
  const selectedIds = () => read().filter(item => has(item.id)).map(item => item.id)
  function openQuestion() {
    const ids = selectedIds()
    if (!ids.length) return
    const question = field("Вопрос", "Что уточнить?", true)
    const error = signal("")
    question.input.named("linked-question-text")
    Router.push(page([
      heading("Новый вопрос"),
      caption("Реплик: " + ids.length),
      question.node,
      action("Добавить", () => {
        const text = question.input.value.trim()
        if (!text) { error.value = "Напишите вопрос."; return }
        try { addQuestion(text, ids) }
        catch { error.value = "Не удалось добавить вопрос."; return }
        question.input.blur()
        clear()
        Router.pop()
      }).named("add-linked-question"),
      UIColumn(() => error.value ? [caption(error.value)] : []),
    ], () => Router.pop()))
  }
  function requestRemoval(ids: string[], after?: () => void) {
    if (!ids.length || !remove) return
    confirmMessageDeletion(ids.length, () => remove(ids), after)
  }

  return {
    isActive, has, toggle, clear, start,
    removeOne: remove ? (id: string) => requestRemoval([id]) : undefined,
    toolbar: UIRow(
      smallButton("Отмена", clear, undefined, 13).style({ px: 5 }).named("cancel-selection"),
      UIText(() => selected.value.size ? "Выбрано: " + selected.value.size : "Выберите реплики")
        .style({ fontSize: 13, color: ink.textMuted, flexGrow: 1, flexBasis: 0 }),
      smallButton("Вопрос", openQuestion, () => selected.value.size > 0, 13)
        .style({ px: 5, display: () => selected.value.size > 0 ? "flex" : "none" }).named("question-from-selection"),
      remove ? smallButton("Удалить", () => requestRemoval(selectedIds(), clear), undefined, 13)
        .style({ px: 5, color: ink.danger, display: () => selected.value.size > 0 ? "flex" : "none" })
        .named("delete-selected-messages") : null,
    ).style({ display: () => active.value ? "flex" : "none", px: 8, py: 4,
      gap: 4, alignItems: "center", borderBottom: "1px solid " + ink.border }),
  }
}

export function confirmMessageDeletion(count: number, remove: () => boolean, after?: () => void) {
  const error = signal(false)
  const back = () => Router.pop()
  Router.push(page([
    heading(count === 1 ? "Удалить реплику?" : "Удалить выбранное?", 31),
    count > 1 ? caption("Реплик: " + count) : null,
    action("Удалить", () => {
      if (!remove()) { error.value = true; return }
      back()
      after?.()
    }).style({ bgColor: ink.danger }).named("confirm-delete-messages"),
    smallButton("Отмена", back).named("cancel-delete-messages"),
    UIColumn(() => error.value ? [caption("Не удалось удалить.")] : []),
  ], back))
}

export function openMessageEditor(message: Message, speakers: [string, string] | undefined,
  save: (updated: Message) => boolean) {
  const edit = messageField(message.text)
  const speaker = signal(message.speaker)
  const error = signal("")
  edit.input.named("edit-message-text")
  Router.push(page([
    heading("Правка реплики", 30),
    UIRow(...([0, 1, null] as const).map(slot => smallButton(
      speakerName(slot, speakers), () => { speaker.value = slot }, () => speaker.value === slot,
    ).named("assign-speaker-" + slot))).style({ gap: 6, flexWrap: "wrap" }),
    edit.node,
    action("Сохранить", () => {
      const text = edit.input.value.trim()
      if (!text) { error.value = "Введите текст реплики."; return }
      if ((text !== message.text || speaker.value !== message.speaker) &&
        !save({ ...message, text, speaker: speaker.value })) {
        error.value = "Не удалось сохранить правку."
        return
      }
      edit.input.blur()
      Router.pop()
    }).named("save-message"),
    UIColumn(() => error.value ? [caption(error.value)] : []),
  ], () => Router.pop()))
}

function messageMenu(selection: ReturnType<typeof messageSelection>,
  edit?: (message: Message) => void, beforeOpen?: () => void) {
  let current: Message | undefined
  const remove = selection.removeOne
  function choose(action: (message: Message) => void) {
    const message = current
    current = undefined
    menu.hide()
    if (message) action(message)
  }
  function menuItem(label: string, action: (message: Message) => void, color = ink.text) {
    return UIButton(sectionTitle(label).style({ fontSize: 14, color, textWrap: "nowrap" }))
      .style({ minHeight: 44, px: 10, borderRadius: 8, justifyContent: "flex-start",
        $pressed: { bgColor: ink.lavender } })
      .onClick(() => choose(action))
  }
  const menu = UIPopover(
    menuItem("Выбрать", message => selection.start(message.id)).named("select-message-action"),
    edit ? menuItem("Редактировать", edit).named("edit-message-action") : null,
    remove ? menuItem("Удалить реплику", message => remove(message.id), ink.danger)
      .named("delete-message-action") : null,
  ).style({ width: 180, p: 5, gap: 2, bgColor: ink.surface, borderRadius: 13,
    border: "1px solid " + ink.border }).named("message-menu")
  return (anchor: UIButton, message: Message) => {
    const screen = Router.current
    beforeOpen?.()
    setTimeout(() => {
      if (Router.current !== screen || !anchor.getBoundingClientRect()?.height) return
      current = message
      menu.show(anchor)
    }, 0)
  }
}

type Row =
  | { key: string; message: Message; name: string }
  | { key: string; question: Question }

export function timeline(
  read: () => { messages: Message[]; questions: Question[]; speakers?: [string, string] },
  options: { editMessage?: (message: Message) => void; editQuestion?: (question: Question) => void
    beforeMessageMenu?: () => void
    selection?: ReturnType<typeof messageSelection>; startAt?: Question; follow?: boolean } = {},
) {
  const openMenu = options.selection
    ? messageMenu(options.selection, options.editMessage, options.beforeMessageMenu) : undefined
  const destination = signal({ anchor: options.startAt?.turnIds[0], links: options.startAt?.turnIds ?? [] })
  let list: UIVirtualizedList<Row> | undefined
  let viewport: { lastKey?: string; tail?: { key: string; node: UIColumn | UIRow } } = {}
  let pendingReveal = false
  let revealVersion = 0
  function scrollToEnd() {
    const frame = list?.getBoundingClientRect()
    if (!frame?.height || !viewport.lastKey) return
    const tail = viewport.tail?.key === viewport.lastKey ? viewport.tail.node.getBoundingClientRect() : null
    if (!tail?.height || tail.top > frame.bottom + frame.height || tail.bottom < frame.top) {
      // A new inverted window reaches the end without jumping across unmounted rows.
      destination.value = { anchor: undefined, links: [] }
    } else if (tail.bottom > frame.bottom) list?.scrollToEnd(false)
  }
  function reveal() {
    if (!pendingReveal) return
    pendingReveal = false
    scrollToEnd()
  }
  function jump(question: Question) {
    const anchor = question.turnIds.find(id => read().messages.some(message => message.id === id))
    if (!anchor) return
    destination.value = { anchor, links: question.turnIds }
  }

  function makeList({ anchor, links }: typeof destination.value) {
    const window: typeof viewport = {}
    viewport = window
    let previous = new Map<string, Row>()
    const includeEarlier = signal(!anchor)
    const linked = new Set(links)
    function track<T extends UIColumn | UIRow>(row: Row, node: T) {
      if (row.key === window.lastKey) window.tail = { key: row.key, node }
      return node
    }
    const next = UIVirtualizedList<Row>({
      inverted: options.follow && !anchor,
      keyOf: row => row.key,
      data: () => {
        const { messages, questions, speakers } = read()
        const byTurn = new Map<string, Question[]>()
        const order = new Map(messages.map((message, index) => [message.id, index]))
        for (const question of questions) {
          const anchor = question.turnIds.reduce((last, id) =>
            (order.get(id) ?? -1) > (order.get(last) ?? -1) ? id : last, question.turnIds[0])
          const items = byTurn.get(anchor)
          if (items) items.push(question)
          else byTurn.set(anchor, [question])
        }
        const rows = messages.flatMap(message => {
          const key = "m:" + message.id
          const name = speakerName(message.speaker, speakers)
          const prior = previous.get(key)
          const row = prior && "message" in prior && prior.message === message && prior.name === name
            ? prior : { key, message, name }
          const linked = (byTurn.get(message.id) ?? []).map(question => {
            const key = "q:" + question.id
            const prior = previous.get(key)
            return prior && "question" in prior && prior.question === question ? prior : { key, question }
          })
          return [row, ...linked]
        })
        window.lastKey = rows[rows.length - 1]?.key
        previous = new Map(rows.map(row => [row.key, row]))
        if (includeEarlier.value) return rows
        // Mount the source first, then prepend older rows without moving the viewport.
        const first = rows.findIndex(row => row.key === "m:" + anchor)
        return first > 0 ? rows.slice(first) : rows
      },
      estimatedHeight: row => "message" in row
        ? 52 + Math.ceil(row.message.text.length / 30) * 23
        : 119 + (Math.ceil(row.question.text.length / 28)
          + Math.ceil(questionAnswer(row.question).length / 26)) * 27,
      render: row => {
        if ("question" in row) {
          const question = row.question
          return track(row, questionCard(question, () => jump(question),
            options.editQuestion ? () => options.editQuestion?.(question) : undefined, {
              inline: true, sourceName: "jump-to-question", editName: "edit-decisions",
            }).style({ mx: 16, my: 6 }))
        }
        const { message, name } = row
        const select = options.selection
        const bubble = UIColumn(
          UIText(() => select?.isActive() ? (select.has(message.id) ? "✓  " : "○  ") + name : name)
            .style({ color: () => select?.has(message.id) ? ink.accent : ink.textMuted, fontSize: 13 }),
          readingText(message.text),
        ).style({ gap: 3, flexShrink: 1 })
        const padding = { px: 11, py: 8, minHeight: 48, borderRadius: 13, maxWidth: "87%" } as const
        const color = () => select?.has(message.id) ? ink.selection
          : linked.has(message.id) ? ink.peach : message.speaker === 1 ? ink.lavender : ink.surface
        let content: UIColumn | UIButton
        if (options.editMessage || select) {
          const button = UIButton(bubble).style({
            ...padding, bgColor: color, justifyContent: "flex-start",
            border: () => "1px solid " + (select?.has(message.id) ? ink.accent : "transparent"),
          }).named("message-" + message.id)
          button.onClick(() => {
            if (select?.isActive()) select.toggle(message.id)
            else if (openMenu) openMenu(button, message)
            else options.editMessage?.(message)
          })
          if (select) button.onLongPress(() => {
            if (!select.isActive()) select.start(message.id)
          })
          content = button
        } else {
          content = UIColumn(bubble).style({ ...padding, bgColor: color }).named("message-" + message.id)
        }
        return track(row, UIRow(content).style({
          px: 16, py: 4, justifyContent: message.speaker === 1 ? "flex-end" : "flex-start",
        }))
      },
    }).style({ flexGrow: 1, flexShrink: 1,
      keyboardDismissMode: options.follow ? "none" : "interactive" }).named("dialogue")

    let previousHeight = 0
    next.onLayout(({ height }) => {
      if (height <= 0) return
      if (!previousHeight && anchor) setTimeout(() => { includeEarlier.value = true }, 16)
      if (previousHeight && previousHeight !== height && pendingReveal) setTimeout(reveal, 0)
      previousHeight = height
    })
    return next
  }

  // A large jump can leave the SDK's current virtual window empty. Mount the same dialogue at the target.
  const node = UIColumn(() => {
    list = makeList(destination.value)
    return [list]
  }).style({ flexGrow: 1, flexShrink: 1 })
  return {
    node, jump, scrollToEnd,
    revealComposer: () => {
      pendingReveal = true
      const version = ++revealVersion
      setTimeout(() => { if (version === revealVersion) reveal() }, 180)
    },
    cancelReveal: () => { pendingReveal = false },
  }
}
