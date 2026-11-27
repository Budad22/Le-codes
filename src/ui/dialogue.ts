import { isOpenQuestion, questionAnswer } from "../meeting/dialogue"
import type { Message, Question, Speaker } from "../meeting/dialogue"
import { action, caption, field, heading, ink, page, sectionTitle } from "./notebook"

export const speakerName = (speaker: Speaker | null, names?: [string, string]) =>
  speaker === null ? "Без автора" : names?.[speaker] || (speaker === 0 ? "Участник 1" : "Участник 2")

export function smallButton(label: string | (() => string), click: () => void, active?: () => boolean,
  fontSize = 14) {
  return UIButton(UIText(label).style({ fontSize, fontWeight: 600,
    color: active ? () => active() ? ink.accent : ink.text : ink.text }))
    .style({
      minHeight: 44, px: 10, py: 4, borderRadius: 10,
      bgColor: active ? () => active() ? ink.selection : ink.surface : ink.surface,
      $pressed: { opacity: 0.65, duration: 110 },
    }).onClick(click)
}

function answerButton(open: boolean, click: () => void) {
  return action(open ? "Ответить" : "Править ответ", click).style({
    minHeight: 44, borderRadius: 10, px: 12, alignSelf: "flex-start",
  })
}

export function openAnswer(question: Question, save: (question: Question) => void) {
  const open = isOpenQuestion(question)
  const answer = field("Ответ", "О чём договорились?", true)
  const error = signal("")
  answer.input.style({ autofocus: true })
  answer.input.value = questionAnswer(question)
  answer.input.named("shared-answer")
  function apply(resolved: boolean) {
    const text = answer.input.value.trim()
    if (resolved && !text) { error.value = "Добавьте ответ."; return }
    try { save({ ...question, answer: text, resolved, agreement: undefined }) }
    catch { error.value = "Не удалось сохранить."; return }
    answer.input.blur()
    Router.pop()
  }
  Router.push(page([
    heading("Вопрос"),
    sectionTitle(question.text),
    answer.node,
    question.note ? caption(question.note) : null,
    action(open ? "Решить" : "Сохранить", () => apply(true)).named("save-decisions"),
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

export function meetingTabs(read: () => Question[], jump: (question: Question) => void,
  answer: (question: Question) => void, onOpen?: () => void) {
  const visible = signal(false)
  const filter = questionFilter()
  function open() {
    onOpen?.()
    visible.value = true
  }
  function showSource(question: Question) {
    visible.value = false
    jump(question)
  }
  const list = UIColumn(() => {
    const open = filter.isOpen()
    const items = read().filter(question => isOpenQuestion(question) === open)
    return items.length ? items.map(question => UIColumn(
      UIButton(
        UIText(question.text).style({ fontSize: 16, flexGrow: 1, flexBasis: 0 }),
        UIText("↑").style({ fontSize: 16, color: ink.clay }),
      ).style({ minHeight: 44, gap: 8, justifyContent: "flex-start", $pressed: { opacity: 0.65 } })
        .onClick(() => showSource(question)).named(open ? "open-question-source" : "solved-question-source"),
      !open && questionAnswer(question) ? caption(questionAnswer(question)) : null,
      answerButton(open, () => answer(question)).named(open ? "answer-open-question" : "answer-solved-question"),
    ).style({ px: 12, py: 6, gap: 4, bgColor: ink.surface, borderRadius: 12,
      border: "1px solid " + ink.border })) : [caption(open ? "Открытых вопросов нет." : "Решённых вопросов нет.")]
  }).style({ gap: 8, px: 16, pt: 10, pb: "comfort-bottom" })
  return {
    visible: () => visible.value,
    close: () => { visible.value = false },
    bar: UIRow(
      smallButton("Диалог", () => { visible.value = false }, () => !visible.value)
        .style({ flexGrow: 1, flexBasis: 0 }).named("dialogue-tab"),
      smallButton("Вопросы", open, () => visible.value)
        .style({ flexGrow: 1, flexBasis: 0 }).named("questions-tab"),
    ).style({ px: 16, pb: 5, gap: 6 }),
    body: UIColumn(
      filter.bar.style({ mx: 16 }),
      UIScrollable(list).style({ flexGrow: 1 }),
    )
      .style({ flexGrow: 1, flexShrink: 1, display: () => visible.value ? "flex" : "none" }),
  }
}

export function messageSelection(
  read: () => Message[], addQuestion: (text: string, turnIds: string[]) => void,
  onStart?: () => void,
  buttonFontSize = 14,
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
  function start(id?: string) {
    if (!active.value) {
      onStart?.()
      active.value = true
    }
    if (id && !has(id)) toggle(id)
  }
  function openQuestion() {
    const ids = read().filter(item => has(item.id)).map(item => item.id)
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

  return {
    isActive, has, toggle, clear, start,
    button: smallButton("Выбрать", () => start(), undefined, buttonFontSize).named("select-messages")
      .style({ display: () => !active.value && read().length ? "flex" : "none" }),
    toolbar: UIRow(
      smallButton("Отмена", clear).named("cancel-selection"),
      UIText(() => selected.value.size ? "Выбрано: " + selected.value.size : "Выберите реплики")
        .style({ fontSize: 13, color: ink.textMuted, flexGrow: 1, flexBasis: 0 }),
      smallButton("Вопрос", openQuestion, () => selected.value.size > 0)
        .style({ display: () => selected.value.size > 0 ? "flex" : "none" }).named("question-from-selection"),
    ).style({ display: () => active.value ? "flex" : "none", px: 12, py: 4,
      gap: 6, alignItems: "center", borderBottom: "1px solid " + ink.border }),
  }
}

type Row =
  | { key: string; message: Message; name: string }
  | { key: string; question: Question }

export function timeline(
  read: () => { messages: Message[]; questions: Question[]; speakers?: [string, string] },
  options: { editMessage?: (message: Message) => void; editQuestion?: (question: Question) => void
    selection?: ReturnType<typeof messageSelection>; startAt?: Question; follow?: boolean } = {},
) {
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
      estimatedHeight: row => "message" in row ? 58 + Math.ceil(row.message.text.length / 32) * 20 : 102,
      render: row => {
        if ("question" in row) {
          const question = row.question
          const open = isOpenQuestion(question)
          return track(row, UIColumn(
            UIButton(UIColumn(
              UIText(open ? "Уточнить" : "Решено").style({ fontSize: 12, color: ink.clay, fontWeight: 600 }),
              UIText(question.text).style({ fontSize: 16, lineHeight: "1.30em" }),
              UIText(question.turnIds.length > 1 ? "К репликам ↑" : "К реплике ↑")
                .style({ fontSize: 13, color: ink.clay }),
            ).style({ gap: 4, flexGrow: 1, flexBasis: 0 })).style({
              justifyContent: "flex-start", minHeight: 52, $pressed: { opacity: 0.64 },
            }).onClick(() => jump(question)).named("jump-to-question"),
            !open ? UIText(questionAnswer(question)).style({
              fontSize: 14, color: ink.clay, lineClamp: 2,
            }) : null,
            options.editQuestion ? answerButton(open, () => options.editQuestion?.(question))
              .named("edit-decisions") : null,
          ).style({ mx: 16, my: 5, p: 11, gap: 3, borderRadius: 13, bgColor: ink.peach }))
        }
        const { message, name } = row
        const select = options.selection
        const bubble = UIColumn(
          UIText(() => select?.isActive() ? (select.has(message.id) ? "✓  " : "○  ") + name : name)
            .style({ color: () => select?.has(message.id) ? ink.accent : ink.textMuted, fontSize: 12 }),
          UIText(message.text).style({ fontSize: 16, lineHeight: "1.42em" }),
        ).style({ gap: 3, flexShrink: 1 })
        const padding = { px: 11, py: 8, minHeight: 48, borderRadius: 13, maxWidth: "87%" } as const
        const color = () => select?.has(message.id) ? ink.selection
          : linked.has(message.id) ? ink.peach : message.speaker === 1 ? ink.lavender : ink.surface
        const content = options.editMessage || select
          ? UIButton(bubble).style({
            ...padding, bgColor: color, justifyContent: "flex-start",
            border: () => "1px solid " + (select?.has(message.id) ? ink.accent : "transparent"),
          }).onClick(() => {
            if (select?.isActive()) select.toggle(message.id)
            else options.editMessage?.(message)
          }).onLongPress(() => select?.start(message.id)).named("message-" + message.id)
          : UIColumn(bubble).style({ ...padding, bgColor: color }).named("message-" + message.id)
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
