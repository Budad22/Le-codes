const bridgeStatus = UIText("Мост WebView ещё не проверен").style({ fontSize: 14 })
const urlInput = UIInput({
  type: "url",
  placeholder: "https://…/index.html",
  autocorrect: false,
  autocapitalize: "none",
  padding: 8,
})
if (UIWebViewNode.supported) {
  const page = UIWebViewNode({ bridge: true, externalLinks: "block" }).style({ flex: 1 })
  let bridgeRequest = 0

  page.onMessage(({ data }) => {
    if (!data || typeof data !== "object" || !("type" in data)) return

    if (data.type === "probe:ready") {
      const request = ++bridgeRequest
      bridgeStatus.text = "Ожидаю ответ от WebView…"
      void page.postMessage({ type: "probe:ping", request }).catch((error: Error) => {
        if (request === bridgeRequest) bridgeStatus.text = `Ошибка моста: ${error.message}`
      })
    }
    if (data.type === "probe:pong" && "request" in data && data.request === bridgeRequest) {
      bridgeStatus.text = "Двусторонний мост WebView работает"
    }
  })
  page.onError(({ message }) => {
    bridgeStatus.text = `Страница WebView не загрузилась: ${message}`
  })

  const open = UIButton(UIText("Открыть стенд")).onClick(() => {
    const url = urlInput.value.trim()
    if (!/^https:\/\/[^\s]+$|^http:\/\/(localhost|127\.0\.0\.1)(:\d+)?(\/[^\s]*)?$/.test(url)) {
      bridgeStatus.text = "Введите HTTPS-адрес стенда или адрес localhost"
      return
    }

    bridgeRequest++
    urlInput.blur()
    bridgeStatus.text = "Открываю WebView…"
    void page.load(url).catch((error: Error) => {
      bridgeStatus.text = `Ошибка WebView: ${error.message}`
    })
  })

  UIScreen(
    UIText("Проверка локальной модели").style({ fontSize: 21, fontWeight: 700 }),
    urlInput,
    open,
    bridgeStatus,
    page,
  ).style({ pt: "safe-top", pb: "safe-bottom", px: 12, gap: 8 }).open()
} else {
  UIScreen(UIText("На этом устройстве недоступен встроенный WebView"))
    .style({ pt: "safe-top", p: 16 }).open()
}
