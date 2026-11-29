# Расшифровка заседаний

Импорт и запись используют один сервис. Диктофон запрашивает запись без дополнительной обработки микрофона на устройствах, которые это поддерживают. Faster Whisper распознаёт русскую речь с временными отметками слов. Sherpa-ONNX определяет число говорящих. В монологе все реплики остаются за одним участником. Два голоса приложение показывает как «Участник 1» и «Участник 2» в порядке первой реплики. Участника можно поправить в редакторе реплики.

## Запуск сервиса

Откройте каталог `transcription` в корне репозитория. Используйте Python 3.12.

### Windows CMD через SSH

На своём компьютере откройте удалённый CMD. Подставьте логин и адрес Windows-сервера.

```cmd
ssh -t user@windows-server cmd.exe
```

На сервере перейдите в папку `transcription`. При первом запуске создайте окружение, установите зависимости и подготовьте модели.

```cmd
cd /d "C:\путь\к\Le-codes\transcription"
py -3.12 -m venv .venv
.venv\Scripts\python.exe -m pip install -r requirements.txt
.venv\Scripts\python.exe prepare_models.py
.venv\Scripts\python.exe -c "import secrets; print(secrets.token_urlsafe(32))"
```

Сохраните выведенный ключ и используйте его при следующих запусках. Если на Windows-сервере с NVIDIA нет библиотек CUDA 12 и cuDNN 9, установите их в то же окружение.

```cmd
.venv\Scripts\python.exe -m pip install nvidia-cuda-runtime-cu12==12.9.79 nvidia-cublas-cu12==12.9.2.10 nvidia-cudnn-cu12==9.28.1.4
```

Для запуска на GPU перейдите в папку `transcription`, подставьте сохранённый ключ и оставьте SSH-сеанс открытым.

```cmd
set "MEETING_ASR_TOKEN=подставьте_свой_ключ"
set "MEETING_ASR_DEVICE=cuda"
set "HF_HUB_DISABLE_TELEMETRY=1"
.venv\Scripts\python.exe start.py
```

### Windows (PowerShell)

```powershell
Set-Location transcription
py -3.12 -m venv .venv
$meetingPython = '.\.venv\Scripts\python.exe'
& $meetingPython -m pip install -r requirements.txt
# Для NVIDIA, если CUDA 12 и cuDNN 9 не установлены в системе:
& $meetingPython -m pip install nvidia-cuda-runtime-cu12==12.9.79 nvidia-cublas-cu12==12.9.2.10 nvidia-cudnn-cu12==9.28.1.4
& $meetingPython prepare_models.py

$env:MEETING_ASR_TOKEN = & $meetingPython -c "import secrets; print(secrets.token_urlsafe(32))"
$env:MEETING_ASR_DEVICE = 'cuda'
$env:HF_HUB_DISABLE_TELEMETRY = '1'
& $meetingPython start.py
```

### Linux

```sh
cd transcription
python3 -m venv .venv
. .venv/bin/activate
python -m pip install -r requirements.txt
python prepare_models.py

export MEETING_ASR_TOKEN="$(python -c 'import secrets; print(secrets.token_urlsafe(32))')"
export MEETING_ASR_DEVICE=cuda
export HF_HUB_DISABLE_TELEMETRY=1
python -m uvicorn server:app --host 127.0.0.1 --port 8765 --no-access-log
```

Скрипт подготовки проверяет SHA-256 моделей голосов. Если файлы уже проверены, загрузка не повторяется. `MEETING_MODELS` задаёт общий путь к этим моделям при подготовке и запуске.

Для GPU установите CUDA 12 и cuDNN 9 согласно [инструкциям Faster Whisper](https://github.com/SYSTRAN/faster-whisper#gpu). Для запуска на CPU задайте `MEETING_ASR_DEVICE=cpu`. При первом запуске загружается модель `turbo` (~1,6 ГБ). `MEETING_ASR_MODEL` принимает имя модели или путь к локальным весам. Если отдельный сервер не может скачать веса, перенесите проверенную папку модели с другой машины, задайте её путь в `MEETING_ASR_MODEL` и установите `HF_HUB_OFFLINE=1`. После подготовки весов сервис может работать без доступа к Hugging Face. Запускайте один процесс Uvicorn, чтобы модели и очередь не дублировались.

## Подключение телефона через Tailscale

Оставьте сервер расшифровки запущенным. Во втором SSH-сеансе на этом же сервере настройте HTTPS через Tailscale Serve.

```cmd
tailscale serve --bg --https=8443 8765
tailscale serve status
```

Подключите телефон к той же сети Tailscale. В LeCodes откройте **«Новое заседание» → «Ещё» → «Сервер расшифровки»**, укажите HTTPS-адрес с портом `8443` из вывода команды и ключ `MEETING_ASR_TOKEN`. Нажмите **«Подключить»**, вернитесь в «Аудио» и выберите файл или нажмите **«Записать» → «Стоп»**. После расшифровки откроется краткий протокол. [Справка Tailscale Serve](https://tailscale.com/docs/reference/tailscale-cli/serve)

Сервис обрабатывает один файл за раз. Обновлённый сервис принимает файлы до 160 МиБ и записи до 90 минут. Сервер держит результат в памяти 10 минут для выдачи приложению. Исходное аудио используется только во время обработки. Реплики сохраняются в журнале на устройстве. Эта конфигурация отправляет запись на выбранный сервер, поэтому для конкурсного режима с полностью локальной обработкой нужна отдельная проверка требований.

## Проверка

При запущенном сервисе используйте тот же `MEETING_ASR_TOKEN`. Передайте JSON со списком проверок. Пути к аудио считаются от каталога JSON, а метки `speaker` обозначают участников внутри каждого файла. Для паузы можно указать `pause` с номером предыдущей реплики `afterTurn`, начиная с единицы, и минимальным интервалом `minimumMs`. Для записи, в которой нет речи, укажите пустой список `turns`.

```json
[
  {"file": "monologue.wav", "turns": [{"speaker": "A", "text": "Начнём с плана."}]},
  {"file": "room-tone.wav", "turns": []}
]
```

```sh
python check_reference.py /path/to/fixtures.json
```

Используйте синтетический монолог и разговор двух разных голосов с длинной паузой. Проверка сверяет слова и авторов независимо от оформления и разбиения на сообщения. Отдельно проверяются нечитаемый файл и авторизация. На телефоне проверьте импорт и запись через LeStore, а также правку реплики и повторное открытие заседания.

Модели различают голоса внутри одной записи. Если первый проход объединяет голоса, сервис сравнивает акустические признаки отдельных фрагментов. Если уверенных различий нет, приложение показывает, что найден один голос. Имена участников задаёт пользователь. Перекрывающиеся голоса, шум и далёкий микрофон могут снижать точность.


## Подготовка коротких копий

Для экономии памяти на телефоне подготовьте компактную OGG-копию. Из папки `transcription`, в окружении с установленными зависимостями сервиса, выполните:

```powershell
$recordings = (Get-ChildItem -LiteralPath "$env:USERPROFILE/Music" -Filter '*.wav' -File).FullName
python prepare_import.py --output "$env:USERPROFILE/Music/СудПом" @recordings
```

Скрипт локально сжимает копии и проверяет длительность. Для локальной модели разделите записи длиннее часа на фрагменты. Затем выберите OGG в разделе «Аудио». Для загрузки большого оригинала можно указать свой обновлённый HTTPS-сервис в меню «Ещё».

## Прежняя серверная конфигурация

В предыдущем выпуске текст передавался через серверную очередь. В текущем выпуске пересказ готовится [на устройстве](../docs/device-inference.md). Движок из `feature/local-processing` связывает пункты с исходными репликами и проверяет, был ли оглашён вывод суда. Для короткой одиночной реплики используется Qwen2.5‑1.5B. Аудио в этот запрос не входит. Очередь очищает исходный текст после результата, а клиент удаляет запись обработки после получения.

Для автоматического запуска укажите `MEETING_RECAP_MODEL_DIR`. Положите в этот каталог `server.path` с абсолютным путём к `llama-server` и два файла весов `Qwen3-4B-Instruct-2507-Q4_K_M.gguf` и `qwen2.5-1.5b-instruct-q4_k_m.gguf`. В подкаталоге `hearing-recap/` сохраните структуру репозитория для `transcription/hearing_recap.mjs` и `engine/`. Установите Node.js 22 или новее. Воркер запускает судебную модель на `127.0.0.1:18807`. Для компактной модели по умолчанию используется `127.0.0.1:18802`, адрес можно задать в `MEETING_RECAP_URL`. Обе модели используют CPU. [Веса Qwen3‑4B](https://huggingface.co/unsloth/Qwen3-4B-Instruct-2507-GGUF/blob/a06e946bb6b655725eafa393f4a9745d460374c9/Qwen3-4B-Instruct-2507-Q4_K_M.gguf) · [Веса Qwen2.5‑1.5B](https://huggingface.co/Qwen/Qwen2.5-1.5B-Instruct-GGUF)

## Воркер прежней очереди LeCodes

В проекте LeCodes задайте закрытый серверный ключ `ASR_WORKER_TOKEN` в **Project Settings → Keys**. В отдельном окружении на сервере команды установите зависимости из `requirements.txt` и подготовьте модели. Запустите `python lecodes_worker.py` с переменными `LECODES_ASR_API` и `ASR_WORKER_TOKEN`. Первая содержит HTTPS-адрес RPC с окончанием `/api`, вторая совпадает с ключом проекта. Параметры модели задаются теми же переменными `MEETING_ASR_DEVICE` и `MEETING_ASR_MODEL`.

Воркер может использовать уже запущенный сервис по адресу `http://127.0.0.1:8765`. В его окружении задайте `ASR_LOCAL_URL` и `MEETING_ASR_TOKEN` этого сервиса. В LeCodes хранится только ключ очереди. Эксперт получает готовую расшифровку в приложении, доступ к серверу или Tailscale ему не требуется.
