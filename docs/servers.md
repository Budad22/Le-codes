# Серверы СудПом

Для [обычного QR](https://le.codes/qr/bai5nuv5) ничего настраивать не нужно. Ниже запуск своих серверов на Windows x64. Открывайте блоки в PowerShell из корня репозитория. Нужны Git, Node.js 22+ и Python 3.12. Для подключения телефона нужна одна сеть [Tailscale](https://tailscale.com/docs/install).

## Расшифровка

В первом окне. Если NVIDIA нет, задайте `MEETING_ASR_DEVICE = 'cpu'` и пропустите установку пакетов NVIDIA.

```powershell
$state = Join-Path $env:LOCALAPPDATA 'SudPom-Servers'
New-Item -ItemType Directory -Path $state -Force | Out-Null
Set-Location transcription
py -3.12 -m venv .venv
$py = '.\.venv\Scripts\python.exe'
& $py -m pip install -r requirements.txt
& $py -m pip install nvidia-cuda-runtime-cu12==12.9.79 nvidia-cublas-cu12==12.9.2.10 nvidia-cudnn-cu12==9.28.1.4
& $py prepare_models.py
$keyFile = Join-Path $state 'asr.key'
if (!(Test-Path -LiteralPath $keyFile)) { & $py -c "import secrets; print(secrets.token_urlsafe(32))" | Set-Content -LiteralPath $keyFile -Encoding ascii }
$env:MEETING_ASR_TOKEN = (Get-Content -Raw -LiteralPath $keyFile).Trim()
$env:MEETING_ASR_DEVICE = 'cuda'
& $py start.py
```

## Разбор реплик

Во втором окне скачайте модель и оставьте её запущенной.

```powershell
$state = Join-Path $env:LOCALAPPDATA 'SudPom-Servers'
New-Item -ItemType Directory -Path $state -Force | Out-Null
$llama = Join-Path $state 'llama-b12844'
$server = Get-ChildItem -LiteralPath $llama -Recurse -Filter 'llama-server.exe' -ErrorAction SilentlyContinue | Select-Object -First 1
if (!$server) {
  $zip = Join-Path $state 'llama-b12844-win-x64.zip'
  curl.exe --fail --location --retry 3 --output $zip 'https://github.com/ggml-org/llama.cpp/releases/download/b12844/llama-b12844-bin-win-cpu-x64.zip'
  if ($LASTEXITCODE) { throw 'llama-server не скачался' }
  Expand-Archive -LiteralPath $zip -DestinationPath $llama -Force -ErrorAction Stop
  $server = Get-ChildItem -LiteralPath $llama -Recurse -Filter 'llama-server.exe' | Select-Object -First 1
}
[IO.File]::WriteAllText((Join-Path $state 'server.path'), $server.FullName)
$model = Join-Path $state 'Qwen3-4B-Instruct-2507-Q4_K_M.gguf'
if (!(Test-Path -LiteralPath $model)) {
  curl.exe --fail --location --retry 3 --output "$model.part" "https://huggingface.co/bartowski/Qwen_Qwen3-4B-Instruct-2507-GGUF/resolve/main/Qwen_Qwen3-4B-Instruct-2507-Q4_K_M.gguf"
  if ($LASTEXITCODE) { throw 'Модель не скачалась' }
  Move-Item -LiteralPath "$model.part" -Destination $model
}
& $server.FullName -m $model --host 127.0.0.1 --port 18807 --ctx-size 8192 --parallel 1 --gpu-layers 0
```

В третьем окне запустите API.

```powershell
$state = Join-Path $env:LOCALAPPDATA 'SudPom-Servers'
$keyFile = Join-Path $state 'analysis.key'
if (!(Test-Path -LiteralPath $keyFile)) { py -3.12 -c "import secrets; print(secrets.token_urlsafe(32))" | Set-Content -LiteralPath $keyFile -Encoding ascii }
$env:MEETING_API_TOKEN = (Get-Content -Raw -LiteralPath $keyFile).Trim()
$env:MEETING_UPSTREAM = 'http://127.0.0.1:18807'
$env:MEETING_API_PORT = '18740'
$env:HEARING_VERIFY_DISAGREEMENTS = '1'
node engine/remote/meeting-server.mjs
```

## Проверить оба сервера

В четвёртом окне. Расшифровка должна вернуть `ready: true`, разбор — вопрос со ссылками на реплики 1 и 2.

```powershell
$state = Join-Path $env:LOCALAPPDATA 'SudPom-Servers'
$asr = (Get-Content -Raw -LiteralPath (Join-Path $state 'asr.key')).Trim()
$analysis = (Get-Content -Raw -LiteralPath (Join-Path $state 'analysis.key')).Trim()
Invoke-RestMethod http://127.0.0.1:8765/v1/health -Headers @{Authorization="Bearer $asr"}
$body = @{ tasks=@('disagreements'); turns=@(
  @{id=1; speakerId='A'; text='Я получил документы в понедельник.'},
  @{id=2; speakerId='A'; text='Документы я получил в среду.'}
)} | ConvertTo-Json -Depth 5
Invoke-RestMethod http://127.0.0.1:18740/v1/hearing/analysis -Method Post -Headers @{Authorization="Bearer $analysis"} -ContentType 'application/json; charset=utf-8' -Body ([Text.Encoding]::UTF8.GetBytes($body)) | ConvertTo-Json -Depth 8
```

## Подключить телефон

Войдите в одну сеть Tailscale на телефоне и сервере. Выполните команды под Windows-пользователем, у которого запущен Tailscale.

```powershell
tailscale serve --bg --https=9443 http://127.0.0.1:8765
tailscale serve --bg --https=9444 http://127.0.0.1:18740
tailscale serve status
```

В **«Ещё» → «Сервер расшифровки»** вставьте HTTPS-адрес с портом `9443` из вывода и ключ `asr.key`. Для **«Сервера разбора»** используйте порт `9444` и `analysis.key`. Адрес вводится без пути. Ключи лежат в `%LOCALAPPDATA%\SudPom-Servers`.

## Воркер прежней очереди LeCodes

Этот блок нужен для сопровождения старой серверной очереди. Текущий QR использует модели на устройстве или серверы, которые пользователь подключил в меню «Ещё». [Текущая архитектура](device-inference.md)

Для старой очереди добавьте `ASR_WORKER_TOKEN` в **Project Settings → Keys** своего проекта. Оставьте расшифровку и модель запущенными. Из корня репозитория скопируйте блок в отдельное окно.

```powershell
$state = Join-Path $env:LOCALAPPDATA 'SudPom-Servers'
$package = Join-Path $state 'hearing-recap'
New-Item -ItemType Directory -Path (Join-Path $package 'transcription') -Force | Out-Null
Copy-Item -LiteralPath 'engine' -Destination $package -Recurse -Force
Copy-Item -LiteralPath 'transcription/hearing_recap.mjs' -Destination (Join-Path $package 'transcription') -Force
$env:MEETING_RECAP_MODEL_DIR = $state
$env:ASR_LOCAL_URL = 'http://127.0.0.1:8765'
$env:MEETING_ASR_TOKEN = (Get-Content -Raw -LiteralPath (Join-Path $state 'asr.key')).Trim()
$env:LECODES_ASR_API = Read-Host 'Адрес API своего проекта, с /api в конце'
$entered = Read-Host 'ASR_WORKER_TOKEN из ключей проекта' -AsSecureString
$env:ASR_WORKER_TOKEN = [Net.NetworkCredential]::new('', $entered).Password
& '.\transcription\.venv\Scripts\python.exe' transcription/lecodes_worker.py
```
