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

## Анализ судебного заседания

`POST /v1/hearing/analysis` принимает до 3000 реплик в хронологическом порядке и до 512 КиБ на запрос. Передайте положительный уникальный `id`, `speakerId`, `text` и необязательную подтверждённую `role`, например `судья`, `истец`, `ответчик` или `свидетель`. Модель получает нумерованные метки говорящих. Таймкоды и исходное аудио остаются у клиента.

Поле `tasks` принимает `summary`, `disagreements` или обе задачи. По умолчанию выполняются обе. Для интеграции используйте следующие поля ответа.

| Поле | Содержимое |
| --- | --- |
| `summary` | Одно изложение в хронологическом порядке. В каждом пункте `kind`, `text` и `turnIds` для перехода к источникам. |
| `disagreements` | Один вопрос на пару. `turnIds` содержит две исходные реплики. `askTurnIds` определяет, кому адресован `question`. Две реплики могут принадлежать одному человеку. |
| `rejected` | Число записей, которые не прошли проверку структуры, ссылок или чисел. |

Адреса моделей задаются через `HEARING_SUMMARY_UPSTREAM` и `HEARING_DISAGREEMENTS_UPSTREAM`. Если отдельный адрес не задан, используется `MEETING_UPSTREAM`. Все адреса должны вести на HTTP-сервисы на `127.0.0.1`. Для адаптеров Qwen укажите их номера в `HEARING_ADAPTERS`, например `{"summary":0,"disagreements":1}`. Остальные параметры HTTPS и авторизации общие.

Длинная расшифровка делится по границам реплик с перекрытием. При проверке результата ответственный сотрудник может открыть обе записи по исходным идентификаторам. Маршрут `/v1/meeting/disagreements` сохраняет формат ранних сборок. Проверки запускаются командой `node --test tests/engine/*.test.mjs`.
