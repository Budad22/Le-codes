import type { Message } from "../meeting/dialogue"
import { confirmMessageDeletion, smallButton, speakerName, timeline } from "./dialogue"
import { action, caption, field, frame, heading, ink, page } from "./notebook"

export function transcriptDraft(
  read: () => Message[],
  speakers: () => [string, string],
  update: (messages: Message[]) => void,
  apply: () => boolean,
  back: () => void,
) {
  const error = signal("")

  function edit(message: Message) {
    const editField = field("Реплика")
    const text = editField.input.named("draft-message-text")
    const speaker = signal(message.speaker)
    const editError = signal("")
    text.style({ minHeight: 105, maxHeight: 260, maxLength: Math.max(4000, message.text.length) })
    text.value = message.text
    Router.push(page([
      heading("Правка реплики", 30),
      UIRow(...([0, 1, null] as const).map(slot => smallButton(
        () => speakerName(slot, speakers()), () => { speaker.value = slot }, () => speaker.value === slot,
      ).named("draft-speaker-" + slot))).style({ gap: 6, flexWrap: "wrap" }),
      editField.node,
      UIColumn(() => editError.value ? [caption(editError.value)] : []),
      action("Сохранить правку", () => {
        const value = text.value.trim()
        if (!value) { editError.value = "Введите текст реплики."; return }
        update(read().map(item => item.id === message.id ? { ...item, text: value, speaker: speaker.value } : item))
        error.value = ""
        text.blur()
        Router.pop()
      }).named("save-draft-message"),
      smallButton("Удалить реплику", () => {
        text.blur()
        confirmMessageDeletion(1, () => {
          update(read().filter(item => item.id !== message.id))
          error.value = ""
          return true
        }, () => Router.pop())
      }).named("delete-draft-message"),
    ], () => Router.pop()))
  }

  const chat = timeline(() => ({ messages: read(), questions: [], speakers: speakers() }), { editMessage: edit })
  return frame(UIColumn(
    UIColumn(
      heading("Черновик расшифровки", 30),
      UIColumn(() => [caption(read().length
        ? "Нажмите на реплику, чтобы исправить или удалить её."
        : "Реплик нет.")]),
    ).style({ px: 16, pt: 16, pb: 10, gap: 5, $landscape: { pt: 5, pb: 5 } }),
    chat.node,
    UIColumn(
      UIColumn(() => error.value ? [caption(error.value)] : []),
      action("Применить", () => {
        if (!apply()) error.value = "Не удалось сохранить. Попробуйте ещё раз."
      }).style({ display: () => read().length ? "flex" : "none" }).named("apply-transcript-draft"),
    ).style({
      px: 16, pt: 8, pb: "comfort-bottom", gap: 4, borderTop: "1px solid " + ink.border,
      $landscape: { pt: 4, pb: "max(safe-bottom, 6px)" },
    }),
  ).style({ flexGrow: 1, flexShrink: 1, flexBasis: 0 }), back, "К аудио")
}
