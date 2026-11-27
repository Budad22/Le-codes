export const ink = theme({
  bg: "#F5F0E5",
  surface: "#FFFCF5",
  text: "#242B25",
  fontFamily: "sans-serif",
  textMuted: "#515E52",
  accent: "#285244",
  border: "#D5CCB8",
  annotation: "#EBE4D2",
  danger: "#8F3C2E",
  "comfort-left": 22,
  "comfort-right": 22,
})

export function heading(text: string) {
  return UIText(text).style({ fontSize: 34, fontWeight: 700, letterSpacing: -0.7 })
}

export function caption(text: string) {
  return UIText(text).style({ color: ink.textMuted, fontSize: 14, fontWeight: 400,
    fontStyle: "normal", lineHeight: "1.45em" })
}

export function action(label: string, click: () => void, primary = false) {
  return UIButton(UIText(label).style({
    color: primary ? ink.surface : ink.accent, fontSize: 16, fontWeight: 700,
  })).style({
    minHeight: 48, px: 14, py: 8, borderRadius: 8,
    bgColor: primary ? ink.accent : ink.surface,
    border: "1px solid " + (primary ? ink.accent : ink.border),
    $pressed: { opacity: 0.72 },
  }).onClick(click)
}

export function page(children: UINodeChild[], back?: () => void) {
  const header = UIRow(
    back ? UIButton(UIText("‹ Назад").style({ color: ink.accent, fontSize: 16 }))
      .style({ minHeight: 48, pr: 12, $pressed: { opacity: 0.65 } }).onClick(back) : null,
    UIText("Протокол встречи").style({ fontSize: 15, fontWeight: 700, color: ink.accent }),
  ).style({ px: "comfort-x", pt: "comfort-top", pb: 8, gap: 12, alignItems: "center",
    borderBottom: "1px solid " + ink.border })
  const screen = UIScreen(header, UIScrollable(
    UIColumn(children).style({ gap: 16, px: "comfort-x", pt: 22, pb: "comfort-bottom" }),
  ).style({ flexGrow: 1 })).style({ bgColor: ink.bg })
  return back ? screen.onBackPressed(back) : screen
}

export function field(label: string, value = "", placeholder = "") {
  const input = UITextArea().style({
    minHeight: 78, maxHeight: 160, p: 12, fontSize: 16,
    bgColor: ink.surface, border: "1px solid " + ink.border, borderRadius: 8,
    placeholder, placeholderColor: ink.textMuted, maxLength: 1200,
    $focused: { borderColor: ink.accent },
  })
  input.value = value
  return { input, node: UIColumn(caption(label), input).style({ gap: 6 }) }
}

export function quote(text: string, speaker: string) {
  return UIColumn(
    caption(speaker),
    UIText("«" + text + "»").style({ fontFamily: "serif", fontSize: 19, fontWeight: 400,
      fontStyle: "normal", lineHeight: "1.45em" }),
  ).style({ bgColor: ink.surface, pl: 13, pr: 12, py: 12, gap: 5,
    borderLeft: "3px solid " + ink.accent })
}
