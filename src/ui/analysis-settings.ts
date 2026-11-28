import { checkHearingServer, hearingServerConnection, readHearingServer, saveHearingServer } from "../meeting/hearing-analysis"
import { openServerSettings } from "./transcription-settings"

export async function openHearingServerSettings() {
  const current = await readHearingServer()
  openServerSettings({
    title: "Сервер разбора",
    detail: "В разбор отправляется только текст реплик. Нажмите «Найти несостыковки» в протоколе.",
    prefix: "analysis",
    placeholder: "https://100.91.51.27:8444",
    current,
    parse: hearingServerConnection,
    check: checkHearingServer,
    persist: saveHearingServer,
  })
}
