# Расшифровка встреч

Импорт и запись используют один сервис. Faster Whisper распознаёт русскую речь с временными отметками слов. Sherpa-ONNX разделяет два голоса в пределах записи. Приложение выводит их в порядке первой реплики как «Участник 1» и «Участник 2». Участника можно поправить в редакторе реплики.

## Запуск сервиса

Выполните из корня репозитория на Linux с Python 3.12 или 3.13.

```sh
cd transcription
python3 -m venv .venv
. .venv/bin/activate
python -m pip install -r requirements.txt

mkdir -p models
curl -fL https://github.com/k2-fsa/sherpa-onnx/releases/download/speaker-segmentation-models/sherpa-onnx-pyannote-segmentation-3-0.tar.bz2 | tar -xj -C models
curl -fL https://github.com/k2-fsa/sherpa-onnx/releases/download/speaker-recongition-models/3dspeaker_speech_eres2net_base_sv_zh-cn_3dspeaker_16k.onnx -o models/3dspeaker_speech_eres2net_base_sv_zh-cn_3dspeaker_16k.onnx

export MEETING_ASR_TOKEN="$(python -c 'import secrets; print(secrets.token_urlsafe(32))')"
export MEETING_ASR_DEVICE=cuda
export HF_HUB_DISABLE_TELEMETRY=1
python -m uvicorn server:app --host 127.0.0.1 --port 8765 --no-access-log
```

Для GPU установите CUDA 12 и cuDNN 9 согласно [инструкциям Faster Whisper](https://github.com/SYSTRAN/faster-whisper#gpu). Для запуска на CPU задайте `MEETING_ASR_DEVICE=cpu`. При первом запуске загружается модель `turbo` (~1,6 ГБ). `MEETING_ASR_MODEL` принимает имя модели или путь к локальным весам. После подготовки весов сервис может работать без доступа к Hugging Face. Запускайте один процесс Uvicorn, чтобы модели и очередь не дублировались.

Для телефона откройте сервис через HTTPS в своей сети. Например, на сервере с [Tailscale Serve](https://tailscale.com/docs/reference/tailscale-cli/serve) выполните `tailscale serve --bg 8765` и подключите телефон к тому же tailnet. В приложении откройте **Аудио → Подключить расшифровку**, введите HTTPS-адрес и значение `MEETING_ASR_TOKEN`. Затем выберите файл или нажмите **Записать разговор → Стоп**. Дождитесь ответа и нажмите **К диалогу**.

Сервис обрабатывает один файл за раз. Лимиты — 48 МБ и час записи. Сервер держит результат в памяти 10 минут для выдачи приложению. Исходное аудио используется только во время обработки. Реплики сохраняются в журнале на устройстве. Эта конфигурация отправляет запись на выбранный сервер, поэтому для конкурсного режима с полностью локальной обработкой нужна отдельная проверка требований.

## Проверка

При запущенном сервисе используйте тот же `MEETING_ASR_TOKEN`.

```sh
python check_reference.py /path/to/reference.ogg
```

Сценарий сверяет слова и голоса в исходном OGG и в файлах AAC/M4A с паузами между репликами и внутри речи одного участника. Отдельно проверяются тишина, нечитаемый файл и авторизация. Исходная запись хранится вне Git. На телефоне проверяйте оба входа через LeStore, включая видимость разных участников, правку реплики и повторное открытие встречи.

Модели различают голоса внутри одной записи. Если первый проход объединяет голоса, сервис сравнивает акустические признаки отдельных фрагментов. Если уверенных различий нет, приложение показывает, что найден один голос. Имена участников задаёт пользователь. Перекрывающиеся голоса, шум и далёкий микрофон могут снижать точность.
