import { checkHearingServer, hearingServerConnection, readHearingServer, saveHearingServer } from "../meeting/hearing-analysis"
import { openServerSettings } from "./transcription-settings"

export async function openHearingServerSettings() {
  const current = await readHearingServer()
  openServerSettings({
    title: "Сервер разбора",
    detail: "Помогает находить несовпадения в диалоге.",
    about: "Сервер разбора — это отдельный компьютер, который сверяет реплики. Например, он может заметить, что участники назвали разные даты одного события. СудПом покажет, где это прозвучало, чтобы вы могли уточнить детали. На сервер отправляется только текст реплик.",
    prefix: "analysis",
    current,
    parse: hearingServerConnection,
    check: checkHearingServer,
    persist: saveHearingServer,
  })
}
