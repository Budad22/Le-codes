# Сервер поиска расхождений

Модель получает текст с номерами реплик и двумя метками говорящих. Звук, имена из журнала и таймкоды остаются в приложении. Для запуска нужны Node.js 22 или новее, Python 3.12 с CUDA, PyTorch, Transformers, PEFT, Accelerate и bitsandbytes, а также локальные четырёхбитные веса Qwen3‑8B и адаптер.

В первом окне PowerShell из корня репозитория запустите модель. `$meetingPython` указывает на Python с указанными пакетами, `$meetingBase` и `$meetingAdapter` на каталоги весов.

```powershell
& $meetingPython engine/remote/qwen_backend.py --base $meetingBase --adapter $meetingAdapter --port 18080 --host-embedding
```

`--host-embedding` оставляет замороженную таблицу входных слов на CPU. Этот режим использован на RTX 3060 Ti с 8 ГБ. Он ожидает один файл `model.safetensors` с входными весами Qwen3.

Во втором окне подготовьте API. Укажите Tailscale IPv4 Windows-сервера, сертификат с этим IPv4 в SAN и соответствующий закрытый ключ. Ключ API хранится отдельно в текстовом файле. Для нового ключа можно использовать `python -c "import secrets; print(secrets.token_urlsafe(36))"`.

```powershell
$env:MEETING_UPSTREAM = 'http://127.0.0.1:18080'
$env:MEETING_API_BIND = $meetingTailnetIp
$env:MEETING_API_PORT = '8443'
$env:MEETING_ADAPTERS = '{"select":0}'
$env:MEETING_TLS_CERT = $meetingCertificate
$env:MEETING_TLS_KEY = $meetingPrivateKey
$env:MEETING_API_TOKEN = (Get-Content $meetingApiTokenFile -Raw).Trim()
node engine/remote/meeting-server.mjs
```

Для сборки Android передайте в `tests/engine/local-model/android/build.py` параметры `--remote-origin` с адресом HTTPS и `--remote-certificate` с открытым сертификатом. Сертификат проверяется приложением, поэтому в системное хранилище Android его устанавливать не нужно. Приложение подключается по Tailscale, сервер принимает соединения на выбранном IPv4. Пользователь вводит ключ API при первом анализе в сеансе.

Маршрут `POST /v1/meeting/disagreements` принимает объект `turns` с полями `id`, `speakerId`, `text` и необязательным `splitNegation`. Ответ содержит `candidates` и `resolved` с номерами реплик. Совместимость входных данных, ссылки на исходные реплики и авторизация проверяются командой `node --test tests/engine/remote-meeting.test.mjs`.
