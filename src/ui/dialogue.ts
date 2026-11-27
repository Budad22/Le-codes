import { isOpenQuestion } from "../meeting/dialogue"
import type { Message, Question, Speaker } from "../meeting/dialogue"
import { action, caption, field, heading, ink, page } from "./notebook"

export const speakerName = (speaker: Speaker | null, names?: [string, string]) =>
  speaker === null ? "Без автора" : names?.[speaker] || (speaker === 0 ? "Участник 1" : "Участник 2")

export function smallButton(label: string | (() => string), click: () => void, active?: () => boolean) {
  return UIButton(UIText(label).style({ fontSize: 14, fontWeight: 600,
    color: active ? () => active() ? ink.accent : ink.text : ink.text }))
    .style({
      minHeight: 44, px: 10, py: 4, borderRadius: 10,
      bgColor: active ? () => active() ? ink.selection : ink.surface : ink.surface,
      $pressed: { opacity: 0.65, duration: 110 },
    }).onClick(click)
}

export function messageSelection(
  read: () => Message[], addQuestion: (text: string, turnIds: string[]) => void,
  onStart?: () => void,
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
    button: smallButton("Выбрать", () => start()).named("select-messages")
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
  function jump(question: Question) {
    const anchor = question.turnIds.find(id => list?.getItem("m:" + id))
    if (!anchor) return
    destination.value = { anchor, links: question.turnIds }
  }

  function makeList({ anchor, links }: typeof destination.value) {
    let previous = new Map<string, Row>()
    const includeEarlier = signal(!anchor)
    const linked = new Set(links)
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
          return UIColumn(
            UIButton(UIColumn(
              UIText(open ? "Уточнить" : "Решено").style({ fontSize: 12, color: ink.accent, fontWeight: 600 }),
              UIText(question.text).style({ fontSize: 16, lineHeight: "1.30em" }),
              UIText(question.turnIds.length > 1 ? "К репликам ↑" : "К реплике ↑")
                .style({ fontSize: 13, color: ink.accent }),
            ).style({ gap: 4, flexGrow: 1, flexBasis: 0 })).style({
              justifyContent: "flex-start", minHeight: 52, $pressed: { opacity: 0.64 },
            }).onClick(() => jump(question)).named("jump-to-question"),
            !open ? UIText(question.agreement?.answer ?? "").style({
              fontSize: 14, color: ink.accent, lineClamp: 2,
            }) : null,
            options.editQuestion ? smallButton(open ? "Ответить" : "Ответ", () => options.editQuestion?.(question))
              .style({ alignSelf: "flex-start" }).named("edit-decisions") : null,
          ).style({ mx: 16, my: 5, p: 11, gap: 3, borderRadius: 13, bgColor: ink.question,
            border: "1px solid " + ink.border })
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
          : linked.has(message.id) ? ink.question : message.speaker === 1 ? ink.raised : ink.surface
        const content = options.editMessage || select
          ? UIButton(bubble).style({
            ...padding, bgColor: color, justifyContent: "flex-start",
            border: () => "1px solid " + (select?.has(message.id) ? ink.accent : "transparent"),
          }).onClick(() => {
            if (select?.isActive()) select.toggle(message.id)
            else options.editMessage?.(message)
          }).onLongPress(() => select?.start(message.id)).named("message-" + message.id)
          : UIColumn(bubble).style({ ...padding, bgColor: color }).named("message-" + message.id)
        return UIRow(content).style({ px: 16, py: 4, justifyContent: message.speaker === 1 ? "flex-end" : "flex-start" })
      },
    }).style({ flexGrow: 1, flexShrink: 1, keyboardDismissMode: "scroll" }).named("dialogue")

    if (anchor) {
      let firstLayout = true
      next.onLayout(({ height }) => {
        if (!firstLayout || height <= 0) return
        firstLayout = false
        setTimeout(() => { includeEarlier.value = true }, 16)
      })
    }
    return next
  }

  // A large jump can leave the SDK's current virtual window empty. Mount the same dialogue at the target.
  const node = UIColumn(() => {
    list = makeList(destination.value)
    return [list]
  }).style({ flexGrow: 1, flexShrink: 1 })
  return { node, scrollToEnd: () => list?.scrollToEnd(true) }
}
