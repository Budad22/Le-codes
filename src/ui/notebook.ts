const display = font("lora", { weights: [400] })
const body = font("golos-text", { weights: [400, 600] })

export const ink = theme({
  bg: "#FCF8F4",
  surface: "#FFFDFB",
  text: "#302436",
  textMuted: "#66596B",
  accent: "#422B4A",
  onAccent: "#FFF8F4",
  border: "#E5DCE5",
  lavender: "#EDE4F2",
  peach: "#F9E2D3",
  clay: "#743F3A",
  danger: "#86372E",
  fontFamily: body,
  "comfort-left": 22,
  "comfort-right": 22,
})

function logomark(size: number) {
  return UIImage(asset("../../assets/brand/protocol.png")).style({
    width: size, height: size, borderRadius: Math.round(size * 0.24),
  })
}

export function heading(text: string, size = 37) {
  return UIText(text).style({
    fontFamily: display, fontSize: size, fontWeight: 400, lineHeight: "1.13em", letterSpacing: -0.9,
  })
}

export function caption(text: string) {
  return UIText(text).style({ color: ink.textMuted, fontSize: 14, lineHeight: "1.43em" })
}

export function sectionTitle(text: string) {
  return UIText(text).style({ fontSize: 16, fontWeight: 600 })
}

export function action(label: string, click: () => void) {
  return UIButton(
    UIText(label).style({ color: ink.onAccent, fontSize: 16, fontWeight: 600 }),
  ).style({
    minHeight: 52, px: 16, py: 10, borderRadius: 15, bgColor: ink.accent,
    $pressed: { opacity: 0.78, duration: 110 },
  }).onClick(click)
}

export function demoRow(label: string, click: () => void) {
  return UIButton(
    UIText(label).style({ color: ink.accent, fontSize: 15, flexGrow: 1, flexBasis: 0 }),
    UIText("›").style({ color: ink.accent, fontSize: 23 }),
  ).style({
    minHeight: 48, px: 2, py: 7, gap: 10, borderBottom: "1px solid " + ink.border,
    $pressed: { opacity: 0.7, duration: 110 },
  }).onClick(click)
}

export function page(children: UINodeChild[], back?: () => void) {
  const header = UIRow(
    logomark(37),
    UIText("Протокол").style({ fontWeight: 600, fontSize: 18, flexGrow: 1 }),
    back ? UIButton(UIText("‹ Назад").style({ color: ink.accent, fontSize: 15, fontWeight: 600 }))
      .style({ minHeight: 48, px: 8, $pressed: { opacity: 0.68, duration: 110 } })
      .onClick(back).named("screen-back") : null,
  ).style({
    px: "comfort-x", pt: "comfort-top", pb: 11, minHeight: 58, gap: 10, alignItems: "center",
    borderBottom: "1px solid " + ink.border,
  })
  const screen = UIScreen(header, UIScrollable(
    UIColumn(children).style({ gap: 16, px: "comfort-x", pt: 24, pb: "comfort-bottom" }),
  ).style({ flexGrow: 1 })).style({ bgColor: ink.bg })
  return back ? screen.onBackPressed(back) : screen
}

export function homeIntro() {
  return UIColumn(
    UIRow(
      heading("После\nвстречи", 34).style({ flexGrow: 1, flexBasis: 0 }),
      UIImage(asset("../../assets/brand/conversation.png")).style({ width: 83, height: 83 }),
    ).style({ alignItems: "center", gap: 6 }),
    UIText("Сохраните важные реплики и вопросы, к которым нужно вернуться.").style({
      fontSize: 16, color: ink.textMuted, lineHeight: "1.45em", maxWidth: 310,
    }),
  ).style({ gap: 11, px: 19, py: 20, borderRadius: 22, bgColor: ink.lavender })
}

export function field(label: string, placeholder = "", short = false) {
  const input = UITextArea().style({
    minHeight: short ? 52 : 72, maxHeight: 160, p: 12, fontSize: 16,
    bgColor: ink.surface, border: "1px solid " + ink.border, borderRadius: 12,
    placeholder, placeholderColor: ink.textMuted, maxLength: 1200,
    $focused: { borderColor: ink.accent },
  })
  return { input, node: UIColumn(sectionTitle(label), input).style({ gap: 6 }) }
}

export function quote(text: string, participant: 1 | 2, name?: string) {
  return UIColumn(
    UIRow(
      UIColumn().style({ width: 7, height: 7, borderRadius: 4,
        bgColor: participant === 1 ? ink.accent : ink.clay }),
      caption(name || (participant === 1 ? "Первый участник" : "Второй участник")),
    ).style({ gap: 7, alignItems: "center" }),
    UIText("«" + text + "»").style({
      fontFamily: display, fontSize: 18, fontWeight: 400, lineHeight: "1.40em",
    }),
  ).style({
    bgColor: ink.surface, px: 15, py: 12, gap: 5, borderRadius: 13,
    border: "1px solid " + ink.border,
  })
}

export function questionNote(label: string, text: string) {
  return UIColumn(
    UIText(label).style({ color: ink.clay, fontWeight: 600, fontSize: 14 }),
    heading(text, 28),
  ).style({ px: 17, py: 15, gap: 7, bgColor: ink.peach, borderRadius: 16 })
}
