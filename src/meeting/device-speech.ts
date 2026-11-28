import type { Turn } from "../contracts/meeting-engine"
import { decodeLocalTurns } from "./local-speech"

const settings: { url?: string } = asset("../../assets/device-speech.json")
const releaseUrl = settings.url?.trim() ?? ""
export const deviceSpeechAvailable = /^https:\/\/[a-z0-9.-]+(?::\d+)?(?:\/[^#]*)?$/i.test(releaseUrl)
  && UIWebViewNode.supported

export function deviceSpeechView(meeting: string, handlers: {
  attach: (name?: string) => void
  transcript: (job: string, turns: readonly Turn[], name: string) => void
}) {
  const url = releaseUrl + "#lecodes-audio=" + meeting
  const status = signal("Открываем распознавание…")
  let trusted = false
  const view = UIWebViewNode({ url, bridge: true, externalLinks: "block" })
    .style({ flexGrow: 1, flexShrink: 1, width: "100%" })
  view.onNavigate(({ url: target }) => { trusted = target.split("#")[0] === releaseUrl })
  view.onLoad(({ url: target }) => {
    trusted = target.split("#")[0] === releaseUrl
    status.value = trusted ? "" : "Адрес распознавания изменился."
  })
  view.onError(() => { status.value = "Не удалось открыть распознавание. Проверьте интернет." })
  view.onMessage(({ data }) => {
    if (!trusted || !data || typeof data !== "object" || Array.isArray(data)) return
    if (data.type === "detached") handlers.attach()
    if (data.type === "attachment" && typeof data.name === "string") handlers.attach(data.name.slice(0, 256))
    if (data.type !== "transcript" || typeof data.job !== "string" || !/^[a-f0-9-]{36}$/i.test(data.job)
      || typeof data.name !== "string") return
    try {
      const turns = decodeLocalTurns(data.turns)
      if (turns.length) handlers.transcript(data.job, turns, data.name.slice(0, 256))
    } catch {
      status.value = "Не удалось получить реплики."
    }
  })
  return { view, status }
}
