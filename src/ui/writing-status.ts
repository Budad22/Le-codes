import { ink } from "./notebook"

const currentPage = signal(Router.current)
Router.addEventListener("change", page => { currentPage.value = page })

const paper = "#FFFCF4"
function stationery() {
  const sheet = new Canvas(58, 46, { pixelRatio: 2 })
  sheet.fillStyle = "#DAD4C5"
  sheet.beginPath().roundRect(6, 6, 38, 37, 4).fill()
  sheet.fillStyle = paper
  sheet.strokeStyle = "#A79E88"
  sheet.lineWidth = 1
  sheet.beginPath().roundRect(4.5, 4, 38, 37, 4).fill().stroke()
  sheet.lineCap = "round"
  sheet.strokeStyle = "#8F8676"
  for (const x of [14, 31]) sheet.beginPath().moveTo(x, 2).lineTo(x, 7).stroke()
  sheet.fillStyle = "#B78F63"
  sheet.fillRect(10, 11, 10, 2)
  sheet.strokeStyle = "#E7E0CF"
  for (const y of [22, 31]) sheet.beginPath().moveTo(10, y).lineTo(37, y).stroke()

  const script = new Canvas(26, 7, { pixelRatio: 2 })
  script.strokeStyle = "#344D61"
  script.lineWidth = 1.5
  script.lineCap = "round"
  script.beginPath().moveTo(1, 5).quadraticCurveTo(4, 4, 5, 2).quadraticCurveTo(6, 0, 5, 5)
    .quadraticCurveTo(6, 6, 9, 3).quadraticCurveTo(10, 2, 10, 5).quadraticCurveTo(11, 6, 14, 3)
    .quadraticCurveTo(15, 2, 15, 5).quadraticCurveTo(16, 6, 19, 4).quadraticCurveTo(21, 3, 25, 4).stroke()

  // The point sits at (1, 18). Move this point along the ink as the lines emerge.
  const pencil = new Canvas(16, 20, { pixelRatio: 2 })
  pencil.fillStyle = "#C48A50"
  pencil.beginPath().moveTo(2, 13).lineTo(10, 1).quadraticCurveTo(11, -0.3, 13, 1)
    .lineTo(15, 2.4).lineTo(6.4, 16).closePath().fill()
  pencil.strokeStyle = "#EFCC91"
  pencil.lineWidth = 1
  pencil.beginPath().moveTo(4, 13).lineTo(11, 2.5).stroke()
  pencil.fillStyle = "#DFBD89"
  pencil.beginPath().moveTo(2, 13).lineTo(6.4, 16).lineTo(1, 18.5).closePath().fill()
  pencil.fillStyle = "#263748"
  pencil.beginPath().moveTo(1.5, 16).lineTo(3.6, 17.2).lineTo(1, 18.5).closePath().fill()
  return { sheet, script, pencil }
}

let art: ReturnType<typeof stationery> | undefined

function writingNote(label: () => string) {
  const { sheet, script, pencil } = art ??= stationery()
  const motion = Timeline({ loop: true, loopMode: "restart" })
  const duration = 2750
  function line(top: number, width: number, start: number, end: number) {
    const cover = UIBox().style({ position: "absolute", left: 0, top: 0, width, height: 7, bgColor: paper })
    motion.add(cover, { transform: ["translateX(0px)", "translateX(" + width + "px)"],
      duration: end - start, easing: "linear" }, { at: start })
    return UIBox(UIImage(script).style({ width, height: 7 }), cover)
      .style({ position: "absolute", left: 10, top, width, height: 7, overflow: "hidden" })
  }
  const pen = UIImage(pencil).style({ position: "absolute", left: 9, top: 2, width: 16, height: 20 })
  const note = UIBox(
    UIImage(sheet).style({ width: 58, height: 46 }),
    line(15, 26, 140, 1040), line(24, 19, 1300, 2020), pen,
  ).style({ width: 58, height: 46, flexShrink: 0, pointerEvents: "none" }).named("writing-note")
  const path = [[0, 0, 0], [140, 0, 0], [370, 6, -1], [640, 14, 1], [1040, 26, 0],
    [1160, 15, -3], [1300, 0, 9], [1580, 7, 8], [1790, 13, 10], [2020, 19, 9],
    [2230, 21, 5], [2460, 21, 5], [duration, 0, 0]]
  motion.add(pen, { duration, easing: "linear", times: path.map(([ms]) => ms / duration),
    transform: path.map(([, x, y]) => "translate(" + x + "px, " + y + "px)") }, { at: 0 })
  const row = UIRow(note, UIText(label).style({ color: ink.textMuted, fontSize: 14, lineHeight: "1.43em",
    flexGrow: 1, flexBasis: 0, minWidth: 0 })).style({ gap: 9, alignItems: "center" }).named("writing-status")

  function sync() {
    const visiblePage = currentPage.value
    let root: UINode | null = row
    while (root && root.type !== "screen") root = (root as UIRow).parent
    if (root && Object.is(root, visiblePage) && note.getBoundingClientRect()?.width) {
      if (!motion.playing) motion.play()
    } else if (motion.playing) motion.cancel()
  }
  note.onLayout(sync)
  return { row, sync, stop: () => motion.cancel() }
}

/** A mounted status owns one native animation. Idle and covered views do no animation work. */
export function writingStatus(label: () => string) {
  let drawing: ReturnType<typeof writingNote> | undefined
  return UIColumn(() => {
    if (!label()) {
      drawing?.stop()
      drawing = undefined
      return []
    }
    drawing ??= writingNote(label)
    drawing.sync()
    return [drawing.row]
  }).style({ display: () => label() ? "flex" : "none" })
}
