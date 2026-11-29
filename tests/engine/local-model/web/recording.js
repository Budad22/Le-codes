import { hasSeparateTracks } from "./public/stereo-speech.mjs"

export const speechWeightBytes = __SPEECH_WEIGHT_BYTES__

export function connectRecording({ onTurns, canPrepare, onBusy }) {
  const panel = document.querySelector("#recording")
  const prepare = panel.querySelector("#prepare-speech")
  const record = panel.querySelector("#record")
  const file = panel.querySelector("#audio-file")
  const status = panel.querySelector("#speech-status")
  const stop = panel.querySelector("#stop-speech")
  const player = panel.querySelector("#playback")
  let clipEnd = Infinity
  player.ontimeupdate = () => {
    if (player.currentTime >= clipEnd) { player.pause(); clipEnd = Infinity }
  }
  let worker, recorder, stream, pendingAudio
  let locked = false

  function busy(value) {
    locked = value
    onBusy(value)
    file.disabled = value || !worker
    record.disabled = value || !worker
    stop.hidden = !value
  }
  function releaseMic() {
    stream?.getTracks().forEach(track => track.stop())
    stream = undefined
  }
  function reset(message) {
    if (recorder) {
      recorder.onstop = null
      recorder.onerror = null
      recorder.ondataavailable = null
      if (recorder.state === "recording") recorder.stop()
    }
    recorder = undefined
    releaseMic()
    worker?.terminate()
    worker = undefined
    pendingAudio = undefined
    busy(false)
    record.textContent = "Записать заседание"
    prepare.disabled = false
    status.textContent = message
  }
  async function decode(blob) {
    const current = worker
    let audio
    try {
      busy(true)
      status.textContent = "Разделяю запись по голосам…"
      pendingAudio = blob
      audio = new AudioContext({ sampleRate: 16000 })
      const decoded = await audio.decodeAudioData(await blob.arrayBuffer())
      if (worker !== current) return
      if (decoded.numberOfChannels === 2 && hasSeparateTracks(decoded.getChannelData(0), decoded.getChannelData(1))) {
        const channels = [decoded.getChannelData(0).slice(), decoded.getChannelData(1).slice()]
        current.postMessage({ type: "transcribe", channels }, channels.map(x => x.buffer))
        return
      }
      const samples = new Float32Array(decoded.length)
      for (let channel = 0; channel < decoded.numberOfChannels; channel++) {
        const data = decoded.getChannelData(channel)
        for (let i = 0; i < samples.length; i++) samples[i] += data[i] / decoded.numberOfChannels
      }
      if (worker === current) current.postMessage({ type: "transcribe", samples }, [samples.buffer])
    } catch (e) {
      if (worker === current) reset("Ошибка чтения записи: " + e.message)
    } finally {
      await audio?.close()
    }
  }
  prepare.onclick = () => {
    if (!canPrepare()) {
      status.textContent = "Суммарный размер весов для голоса и текста превышает 2,5 ГБ."
      return
    }
    worker = new Worker(new URL("./speech-worker.js", document.baseURI))
    prepare.disabled = true
    busy(true)
    status.textContent = "Открываю модели речи…"
    worker.onerror = e => reset(e.message || "Ошибка модуля распознавания")
    worker.onmessage = ({ data }) => {
      if (data.error) return reset(data.error)
      if (data.progress) { status.textContent = data.progress; return }
      busy(false)
      if (data.ready) status.textContent = "Можно записать заседание или выбрать аудиофайл."
      if (data.turns) {
        if (player.src) URL.revokeObjectURL(player.src)
        player.src = URL.createObjectURL(pendingAudio)
        pendingAudio = undefined
        player.hidden = false
        clipEnd = Infinity
        status.textContent = data.turns.length ? "Расшифровка готова." : "В записи не выделены реплики."
        onTurns(data.turns)
      }
    }
    worker.postMessage({ type: "prepare" })
  }
  file.onchange = () => {
    if (file.files.length) void decode(file.files[0])
    file.value = ""
  }
  record.onclick = async () => {
    if (recorder?.state === "recording") { record.disabled = true; recorder.stop(); return }
    const current = worker
    try {
      busy(true)
      status.textContent = "Ожидаю доступ к микрофону…"
      const acquired = await navigator.mediaDevices.getUserMedia({ audio: { channelCount: { ideal: 2 } } })
      if (current !== worker) { acquired.getTracks().forEach(track => track.stop()); return }
      stream = acquired
      const activeRecorder = new MediaRecorder(stream)
      recorder = activeRecorder
      const parts = []
      recorder.ondataavailable = e => { if (e.data.size) parts.push(e.data) }
      recorder.onerror = e => reset(e.error?.message || "Ошибка микрофона")
      recorder.onstop = () => {
        if (worker !== current || recorder !== activeRecorder) return
        const blob = new Blob(parts, { type: activeRecorder.mimeType })
        recorder = undefined
        releaseMic()
        record.textContent = "Записать заседание"
        void decode(blob)
      }
      recorder.start()
      record.disabled = false
      record.textContent = "Закончить и расшифровать"
      status.textContent = "Идёт запись."
    } catch (e) { if (worker === current) reset(e.message) }
  }
  stop.onclick = () => reset("Обработка записи остановлена.")
  return { get allocatedBytes() { return worker ? speechWeightBytes : 0 },
    async play(turn) {
      if (player.hidden) return
      clipEnd = turn.endMs / 1000
      player.currentTime = turn.startMs / 1000
      try { await player.play() } catch (e) { status.textContent = e.message }
    },
    setDisabled(value) { panel.disabled = value && !locked } }
}
