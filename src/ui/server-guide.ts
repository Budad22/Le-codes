import { caption, heading, ink, page, sectionTitle } from "./notebook"

function commands(text: string) {
  return UIColumn(UIText(text).style({ fontSize: 13, lineHeight: "1.5em" })).style({
    p: 12, borderRadius: 10, bgColor: ink.lavender,
  })
}

export function openServerGuide() {
  Router.push(page([
    heading("Запуск серверов", 30),
    caption("Команды для Windows CMD. Откройте корень репозитория Le-codes на сервере. Подключите сервер и телефон к одной сети Tailscale."),
    sectionTitle("Сервер расшифровки"),
    caption("Установите Python 3.12. При первом запуске установите зависимости и скачайте модели."),
    commands(String.raw`cd transcription
py -3.12 -m venv .venv
.venv\Scripts\python.exe -m pip install -r requirements.txt
.venv\Scripts\python.exe prepare_models.py`),
    caption("Сгенерируйте ключ. Подставьте его и запустите сервис из папки transcription."),
    commands('py -3.12 -c "import secrets; print(secrets.token_urlsafe(36))"'),
    commands(String.raw`set "MEETING_ASR_TOKEN=СВОЙ_КЛЮЧ"
set "MEETING_ASR_DEVICE=cpu"
.venv\Scripts\python.exe start.py`),
    caption("Для NVIDIA установите CUDA 12 и cuDNN 9 и используйте cuda вместо cpu. В отдельном окне CMD включите HTTPS."),
    commands("tailscale serve --bg --https=8443 8765"),
    caption("В «Править» → «Ещё» → «Сервер расшифровки» укажите HTTPS-адрес из Tailscale и ключ. В новом заседании «Ещё» доступно сразу."),
    sectionTitle("Сервер разбора"),
    caption("Нужны Node.js 22+, Python 3.12, PyTorch с CUDA, transformers, peft, accelerate, bitsandbytes и локальные четырёхбитные веса Qwen3-8B. Из корня репозитория запустите модель, подставив путь к её весам."),
    commands(String.raw`py -3.12 engine\remote\qwen_backend.py --base "C:\models\Qwen3-8B" --port 18080`),
    caption("Во втором окне CMD задайте отдельный ключ и запустите API из корня репозитория."),
    commands(String.raw`set "MEETING_API_TOKEN=СВОЙ_КЛЮЧ"
set "MEETING_UPSTREAM=http://127.0.0.1:18080"
set "MEETING_API_BIND=127.0.0.1"
set "MEETING_API_PORT=18740"
node engine\remote\meeting-server.mjs`),
    caption("В третьем окне CMD включите HTTPS."),
    commands("tailscale serve --bg --https=8444 18740"),
    caption("Чтобы увидеть HTTPS-адреса обоих сервисов, выполните tailscale serve status. В «Ещё» → «Сервер разбора» введите адрес с портом 8444 и ключ. Затем откройте «Протокол» и нажмите «Найти несовпадения»."),
  ], () => Router.pop()))
}
