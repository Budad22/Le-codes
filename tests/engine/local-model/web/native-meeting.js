// Android's local server serves this page and performs inference in the same process tree.
export async function openNativeMeeting(key, port) {
  if (!["127.0.0.1", "localhost", "[::1]"].includes(location.hostname) || !key || !Number.isInteger(port) || port < 1 || port > 65535) {
    throw Error("Откройте заседание из приложения на телефоне.")
  }
  const local = "http://127.0.0.1:" + port
  const headers = { Authorization: "Bearer " + key, "Content-Type": "application/json" }
  const adapters = await fetch(local + "/lora-adapters", { headers, cache: "no-store" })
  if (!adapters.ok) throw Error("Локальная модель недоступна. Откройте приложение ещё раз.")
  const files = await adapters.json()
  if (!["meeting-adapter.gguf", "meeting-verifier.gguf"].every((name, i) =>
    files.some(a => a.id === i && a.path.endsWith("/" + name)))) {
    throw Error("Проверьте файлы адаптеров в приложении.")
  }
  return {
    topicVerifier: files.some(a => a.id === 1 && a.task_name === "meeting-topic-verifier"),
    async createChatCompletion(messages, options) {
      const response = await fetch(local + "/v1/chat/completions", {
        method: "POST", headers, signal: options.abortSignal, cache: "no-store",
        body: JSON.stringify({ messages, temperature: 0, max_tokens: options.nPredict, grammar: options.grammar,
          lora: files.map(f => ({ id: f.id, scale: Number(f.id === options.adapterId) })) }),
      })
      if (!response.ok) throw Error("Ошибка локальной модели (" + response.status + ")")
      const result = (await response.json()).choices?.[0]
      if (result?.finish_reason !== "stop" || typeof result.message?.content !== "string") {
        throw Error("Модель не закончила ответ. Запустите анализ ещё раз.")
      }
      return result.message.content
    },
  }
}
