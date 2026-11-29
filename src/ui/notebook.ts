const display = font("lora", { weights: [400, 600] })
const body = font("golos-text", { weights: [400, 600] })

const landscape = signal(device.width > device.height)
const keyboardHeight = signal(app.keyboardHeight)
device.addEventListener("resize", (width, height) => { landscape.value = width > height })
app.addEventListener("keyboard", height => { keyboardHeight.value = height })

export const landscapeKeyboard = computed(() => landscape.value && keyboardHeight.value > 0)

export const ink = theme({
  bg: "#F4F1E9",
  surface: "#FCFAF4",
  text: "#1C2634",
  textMuted: "#515D69",
  accent: "#344D61",
  onAccent: "#FFFCF4",
  border: "#DBD7CB",
  fieldBorder: "#78818A",
  lavender: "#E9E9E2",
  selection: "#E0D4B7",
  peach: "#F1ECDD",
  clay: "#61482F",
  danger: "#923D36",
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
    fontFamily: display, fontSize: size, fontWeight: 600, lineHeight: "1.13em", letterSpacing: -0.9,
  })
}

export function caption(text: string) {
  return UIText(text).style({ color: ink.textMuted, fontSize: 14, lineHeight: "1.43em" })
}

export function readingText(text: string, fontSize = 17) {
  return UIText(text).style({ fontSize, color: ink.text, fontWeight: 400, lineHeight: "1.5em" })
}

export function answerText(text: string) {
  return readingText(text, 19).style({ fontFamily: display, lineHeight: "1.42em" })
}

export function sectionTitle(text: string) {
  return UIText(text).style({ fontSize: 16, fontWeight: 600 })
}

export function action(label: string | (() => string), click: () => void) {
  return UIButton(
    UIText(label).style({ color: ink.onAccent, fontSize: 16, fontWeight: 600, flexShrink: 1,
      lineHeight: "1.25em" }),
  ).style({
    minHeight: 52, px: 16, py: 10, borderRadius: 10, bgColor: ink.accent,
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

type PageLayout = { fullWidth?: boolean }

export function frame(content: UINodeChild, back?: () => void, backLabel: string | (() => string) = "Назад",
  layout: PageLayout = {}) {
  const label = typeof backLabel === "string" ? "‹ " + backLabel : () => "‹ " + backLabel()
  const safeSides = { pl: "safe-left", pr: "safe-right" } as const
  const landscapeContent = { maxWidth: 920 }
  const header = UIColumn(UIRow(
    logomark(37).style({ $landscape: { width: 29, height: 29, borderRadius: 7 } }),
    UIText("СудПом").style({ fontFamily: display, fontWeight: 600, fontSize: 19,
      lineHeight: "1.12em", flexGrow: 1, flexShrink: 1, color: ink.onAccent }),
    back ? UIButton(UIText(label).style({ color: ink.onAccent, fontSize: 15, fontWeight: 600 }))
      .style({ minHeight: 48, px: 8, $pressed: { opacity: 0.68, duration: 110 } })
      .onClick(back).named("screen-back") : null,
  ).style({
    width: "100%",
    px: "comfort-x", pt: "comfort-top", pb: 11, minHeight: 58, gap: 10, alignItems: "center",
    $landscape: { ...landscapeContent, minHeight: 48, pt: "safe-top", pb: 0 },
  })).style({
    width: "100%", maxWidth: 680, alignItems: "center",
    bgColor: ink.text,
    $landscape: { maxWidth: "100%", ...safeSides },
  }).named("app-header")
  const body = UIColumn(UIColumn(content).style({
    width: "100%", maxWidth: layout.fullWidth ? "100%" : 680, flexGrow: 1, flexShrink: 1,
    $landscape: layout.fullWidth ? { maxWidth: "100%" } : landscapeContent,
  })).style({
    width: "100%", flexGrow: 1, flexShrink: 1, flexBasis: 0, alignItems: "center", $landscape: safeSides,
  })
  const screen = UIScreen(header, body).style({ bgColor: ink.bg, alignItems: "center" })
  return back ? screen.onBackPressed(back) : screen
}

export function page(children: UINodeChild[], back?: () => void, layout: PageLayout = {}) {
  return frame(UIScrollable(
    UIColumn(children).style({
      gap: 16, px: layout.fullWidth ? 12 : "comfort-x", pt: 24, pb: "comfort-bottom",
      $landscape: { gap: 12, pt: 12 },
    }),
  ).style({ flexGrow: 1, flexShrink: 1, flexBasis: 0 }).named("page-content"), back, undefined, layout)
}

export function homeIntro() {
  return UIColumn(
    UIRow(
      heading("Заседания", 40).style({ flexGrow: 1, flexBasis: 0 }),
    ).style({ alignItems: "center", gap: 6 }),
    UIText("Из аудио в протокол со ссылками на реплики.").style({
      fontSize: 16, color: ink.textMuted, lineHeight: "1.45em", maxWidth: 310,
    }),
  ).style({ gap: 11, px: 19, py: 20, borderRadius: 13, bgColor: ink.lavender, border: "1px solid " + ink.border })
}

function textField(label: string, style: UIInputStyle) {
  const input = UITextArea().style({
    p: 12, fontSize: 16,
    bgColor: ink.surface, border: "1px solid " + ink.fieldBorder, borderRadius: 12,
    placeholderColor: ink.textMuted,
    $focused: { borderColor: ink.accent },
    ...style,
  })
  return { input, node: UIColumn(sectionTitle(label), input).style({ gap: 6 }) }
}

export function field(label: string, placeholder = "", short = false) {
  return textField(label, { minHeight: short ? 52 : 72, maxHeight: 160, maxLength: 1200, placeholder })
}

export function messageField(text: string) {
  const edit = textField("Реплика", { height: "clamp(144px, 32vh, 264px)", lineHeight: "1.45em" })
  edit.input.value = text
  return edit
}
