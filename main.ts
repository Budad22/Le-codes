import { hearingAppUrl } from "./src/hearing-location"

const localPreview = "http://127.0.0.1:4173/"
const url: string = hearingAppUrl || (device.platform === "web" || device.platform === "desktop" ? localPreview : "")
const checking = signal(false)
const state = signal("")
const colors = { paper: "#F5F2EA", ink: "#1C2331", muted: "#545D69", accent: "#354E63", line: "#DEDAD0" }
const serif = font("lora", { weights: [400] })

function title(text: string, size = 38) {
  return UIText(text).style({ fontFamily: serif, color: colors.ink, fontSize: size, lineHeight: "1.15em" })
}

function note(text: string) {
  return UIText(text).style({ color: colors.muted, fontSize: 15, lineHeight: "1.5em" })
}

function button(label: string, click: () => void, primary = false) {
  return UIButton(UIText(label).style({ color: primary ? "#FFFCF6" : colors.accent, fontSize: 16, fontWeight: 600,
    flexShrink: 1 })).style({
    minHeight: 48, px: 12, py: 8, borderRadius: 10, bgColor: primary ? colors.accent : "#FFFCF6",
    border: "1px solid " + (primary ? colors.accent : colors.line),
    $pressed: { opacity: 0.75 },
  }).onClick(click)
}

function page(content: UINodeChild, back?: () => void) {
  const header = UIRow(
    UIText("Протокол заседания").style({ fontFamily: serif, fontSize: 20, color: "#FFF8E9", flexGrow: 1 }),
    back ? UIButton(UIText("Назад").style({ color: "#FFF8E9", fontSize: 15 })).style({ minHeight: 44, px: 8 })
      .onClick(back).named("hearing-back") : null,
  ).style({ width: "100%", pt: "safe-top", px: 18, minHeight: 62, alignItems: "center", bgColor: "#1C2635" })
  const screen = UIScreen(UIColumn(header, content).style({
    width: "100%", height: "100%", flexGrow: 1, bgColor: colors.paper,
  }))
  return back ? screen.onBackPressed(back) : screen
}

function browser() {
  if (url) openURL(url)
}

function workspace() {
  if (!url || checking.value) return
  if (!UIWebViewNode.supported) { browser(); return }
  checking.value = true
  state.value = "Открываю рабочее место…"
  const view = UIWebViewNode({ url, externalLinks: "block" }).style({ width: "100%", flexGrow: 1, flexShrink: 1 })
  const back = () => {
    checking.value = false
    state.value = ""
    Router.pop()
  }
  view.onLoad(() => { state.value = "" })
  view.onError(() => { state.value = "Не удалось открыть рабочее место." })
  Router.push(page(UIColumn(
    UIColumn(() => state.value ? [note(state.value)] : []).style({ px: 12, py: 5 }),
    view,
    button("Открыть в браузере", browser).named("browser-workspace"),
  ).style({ flexGrow: 1, flexShrink: 1 }), back))
}

const demoTurns = [
  ["Судья", "Исследуем запись с камеры подъезда."],
  ["Свидетель", "Я видел, что посетитель вышел через дверь со двора."],
  ["Ответчик", "Посетитель вышел через главный вход. Другой двери он не открывал."],
]
function demonstration() {
  Router.push(page(UIScrollable(UIColumn(
    title("Учебное заседание", 33),
    ...demoTurns.map(([speaker, text]) => UIColumn(
      UIText(speaker).style({ color: colors.muted, fontSize: 14 }),
      UIText(text).style({ color: colors.ink, fontSize: 17, lineHeight: "1.45em" }),
    ).style({ gap: 4, p: 13, bgColor: "#FFFCF6", border: "1px solid " + colors.line, borderRadius: 10 })),
    title("Вопрос для уточнения", 26),
    note("Через какую дверь вышел посетитель?"),
    note("Источники — реплики свидетеля и ответчика."),
  ).style({ p: 18, gap: 13, width: "100%", maxWidth: 610 })).style({ flexGrow: 1 }), () => Router.pop()))
}

Router.init(page(UIScrollable(UIColumn(
  title("Судебное заседание"),
  note("Запись, расшифровка и разбор по исходным репликам."),
  url ? button("Открыть рабочее место", workspace, true).named("start-hearing") : note("Рабочее место подключается при публикации сборки."),
  button("Учебное заседание", demonstration, !url).named("hearing-demo"),
).style({ width: "100%", maxWidth: 610, p: 20, gap: 15 })).style({ flexGrow: 1 })))
