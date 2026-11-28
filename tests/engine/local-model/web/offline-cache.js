// Register only after the user asks to keep the application on this device.
export async function storeOffline(onProgress) {
  if (!navigator.serviceWorker) throw Error("В этом окне недоступна автономная установка")
  const registration = await navigator.serviceWorker.register("./meeting-sw.js", { scope: "./" })
  const worker = registration.installing || registration.waiting || registration.active
  if (!worker) throw Error("Не удалось запустить автономное сохранение")
  if (worker.state !== "activated") {
    await new Promise((resolve, reject) => {
      const changed = () => {
        if (worker.state === "activated" || worker.state === "redundant") {
          worker.removeEventListener("statechange", changed)
          if (worker.state === "activated") resolve()
          else reject(Error("Браузер прервал установку"))
        }
      }
      worker.addEventListener("statechange", changed)
      changed()
    })
  }
  const channel = new MessageChannel()
  return new Promise((resolve, reject) => {
    channel.port1.onmessage = ({ data }) => {
      if (data.progress != null) { onProgress(data.progress); return }
      channel.port1.close()
      if (data.error) reject(Error(data.error))
      else resolve(data.speechReady)
    }
    worker.postMessage({ type: "save" }, [channel.port2])
  })
}
