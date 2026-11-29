import { checkHearingServer, hearingServerConnection, readHearingServer, saveHearingServer } from "../meeting/hearing-analysis"
import { openServerSettings } from "./transcription-settings"

export async function openHearingServerSettings() {
  const current = await readHearingServer()
  openServerSettings({
    title: "Сервер разбора",
    detail: "Помогает находить несовпадения в диалоге.",
    about: "При подготовке протокола СудПом отправит подключённому серверу текст реплик. Сервер сверит их и поможет заметить, например, разные даты одного события. Найденные несовпадения появятся в вопросах для уточнения.",
    prefix: "analysis",
    current,
    parse: hearingServerConnection,
    check: checkHearingServer,
    persist: saveHearingServer,
  })
}
