import "./hearing-style.css"
import { analyzeHearing } from "../../../../engine/hearing/analysis.mjs"
import { meetingText, timestamp } from "./meeting-export.mjs"
import { questionsForReview } from "./meeting-questions.mjs"
import { analyzeRemotely, loadRemoteMeeting } from "./remote-meeting.js"
import { openNativeMeeting } from "./native-meeting.js"
import { storeOffline } from "./offline-cache.js"
import { readAudio, listHearings, saveHearing } from "./hearing-storage.mjs"
import { recordAudio, speechCapture } from "./hearing-capture.mjs"

const by = id => document.getElementById(id)
const make = (tag, value, className) => {
  const node = document.createElement(tag)
  if (value) node.textContent = value
  if (className) node.className = className
  return node
}
const button = (label, action, style = "quiet") => {
  const element = make("button", label, style)
  element.type = "button"
  element.onclick = action
  return element
}
const roles = ["судья", "секретарь", "истец", "ответчик", "третье лицо", "представитель",
  "свидетель", "эксперт", "специалист", "переводчик", "прокурор", "подсудимый", "защитник", "потерпевший"]
for (const role of ["", ...roles]) by("edit-role").append(new Option(role || "Роль не указана", role))

const hash = new URLSearchParams(location.hash.slice(1))
const nativeAudioId = hash.get("lecodes-audio")
const embedded = /^\d+-\d+$/.test(nativeAudioId ?? "")
if (embedded) document.documentElement.dataset.lecodesAudio = "true"
const post = data => { if (embedded) window.lecodes?.postMessage(data) }

const fresh = () => ({
  id: embedded ? "lecodes-" + nativeAudioId : crypto.randomUUID(), title: "", updated: Date.now(), turns: [], questions: [], summary: [], revision: 0, nextId: 1,
})
let hearing = fresh()
let audioUrl
let retryAudio
let audioMode = "idle"
let recorder
let operation = 0
let clipEnd = Infinity
let editing
let closedQuestions = false
let remoteEndpoint
let remoteKey = ""
let native
let analysisPending = false
const speech = speechCapture()
const player = by("playback")
const deliver = by("deliver-audio")
deliver.onclick = deliverTranscript
const rememberKey = "current-hearing"

function persist(audio) {
  hearing.updated = Date.now()
  if (!embedded) { try { localStorage.setItem(rememberKey, hearing.id) } catch {} }
  return saveHearing(hearing, audio).then(
    () => { by("save-status").textContent = "Сохранено на устройстве." },
    () => { by("save-status").textContent = "Не удалось сохранить. Скачай разбор перед закрытием." },
  )
}
function updateTranscript() {
  hearing.revision++
  hearing.summary = []
  hearing.questions = hearing.questions.filter(item => item.manual).map(item => ({ ...item, closed: false }))
  by("review-status").textContent = ""
  void persist()
  render()
}
function deliverTranscript() {
  if (embedded && hearing.audioJob && hearing.turns.length) {
    post({ type: "transcript", job: hearing.audioJob, name: hearing.audioName, turns: hearing.turns })
  }
}
function setAudio(file) {
  player.pause()
  if (audioUrl) URL.revokeObjectURL(audioUrl)
  audioUrl = file ? URL.createObjectURL(file) : undefined
  if (audioUrl) player.src = audioUrl
  else player.removeAttribute("src")
  player.hidden = !file
  by("detach").hidden = !file
  deliver.hidden = !embedded || !file || !hearing.turns.length
  clipEnd = Infinity
}
player.ontimeupdate = () => {
  if (player.currentTime >= clipEnd) {
    player.pause()
    clipEnd = Infinity
  }
}
function setMode(mode, message = "") {
  audioMode = mode
  const idle = mode === "idle"
  const recording = mode === "recording"
  by("record").disabled = !idle && !recording
  by("record").textContent = recording ? "Стоп" : "Записать"
  by("recording-indicator").hidden = !recording
  by("audio-file").disabled = !idle
  by("audio-file").parentElement.dataset.disabled = String(!idle)
  by("cancel-audio").hidden = idle
  by("retry-audio").hidden = !idle || !retryAudio
  by("new-hearing").disabled = !idle
  by("archive-button").disabled = !idle
  by("detach").disabled = !idle
  by("audio-status").textContent = message
}
function moveTo(id) {
  const row = by("turn-" + id)
  if (!row) return
  row.scrollIntoView({ block: "center" })
  row.focus({ preventScroll: true })
}
async function play(turn) {
  if (turn.startMs == null || !audioUrl) return
  clipEnd = turn.endMs / 1000
  player.currentTime = turn.startMs / 1000
  try { await player.play() } catch { by("audio-status").textContent = "Не удалось открыть этот фрагмент." }
}
function evidence(id) {
  const turn = hearing.turns.find(item => item.id === id)
  if (!turn) return make("span")
  const caption = (turn.startMs == null ? "" : timestamp(turn.startMs) + " · ") + (turn.role || turn.speakerId)
  return button(caption, () => moveTo(id), "source")
}
function edit(turn) {
  editing = turn?.id
  by("edit-speaker").value = turn?.speakerId ?? ""
  by("edit-role").value = turn?.role ?? ""
  by("edit-text").value = turn?.text ?? ""
  by("edit-dialog").showModal()
  by("edit-speaker").focus()
}
function turnRow(turn) {
  const row = make("li", "", "turn")
  row.id = "turn-" + turn.id
  row.tabIndex = -1
  const header = make("div", "", "turn-heading")
  const person = make("div", "", "speaker")
  person.append(make("strong", turn.speakerId))
  if (turn.role) person.append(make("span", turn.role, "role"))
  const actions = make("div", "", "row-actions")
  if (turn.startMs != null && audioUrl) actions.append(button(timestamp(turn.startMs), () => void play(turn), "time"))
  actions.append(button("Править", () => edit(turn)))
  header.append(person, actions)
  row.append(header, make("p", turn.text))
  return row
}
function renderSummary() {
  const items = hearing.summary.map(item => {
    const node = make("article", "", "review-card")
    node.append(make("small", item.kind), make("p", item.text))
    node.append(...item.turnIds.map(evidence))
    return node
  })
  by("summary").replaceChildren(...(items.length ? items : [make("p", "Изложение появится здесь.", "muted")]))
}
function renderQuestions() {
  by("filter-open").setAttribute("aria-pressed", String(!closedQuestions))
  by("filter-closed").setAttribute("aria-pressed", String(closedQuestions))
  const cards = hearing.questions.filter(item => Boolean(item.closed) === closedQuestions).map(item => {
    const node = make("article", "", "review-card question-card")
    node.append(make("p", item.question, "question-text"))
    const addressees = [...new Set((item.askTurnIds ?? []).map(id => {
      const turn = hearing.turns.find(item => item.id === id)
      return turn?.role || turn?.speakerId
    }).filter(Boolean))]
    if (addressees.length) node.append(make("small", "Кому — " + addressees.join(", ")))
    for (const id of item.turnIds) {
      const source = hearing.turns.find(turn => turn.id === id)
      if (!source) continue
      const quote = make("blockquote")
      quote.append(make("p", source.text), evidence(id))
      node.append(quote)
    }
    node.append(button(item.closed ? "Снова уточнить" : "Решено", () => {
      item.closed = !item.closed
      void persist()
      renderQuestions()
    }, "secondary"))
    return node
  })
  by("questions").replaceChildren(...(cards.length ? cards : [
    make("p", closedQuestions ? "Решённых вопросов пока нет." : "Открытых вопросов пока нет.", "muted"),
  ]))
}
function render() {
  by("heading-title").textContent = hearing.title || (hearing.turns.length ? "Заседание" : "Новое заседание")
  if (by("case-title").value !== hearing.title) by("case-title").value = hearing.title
  const count = hearing.turns.length
  by("empty").hidden = count !== 0
  by("turn-count").textContent = count ? "Реплик — " + count : ""
  by("turns").replaceChildren(...hearing.turns.map(turnRow))
  by("summarize").disabled = !count || analysisPending
  by("analyze").hidden = !remoteEndpoint && !native
  by("analyze").disabled = !count || analysisPending
  by("add-question").disabled = count < 2
  by("export").disabled = !count
  renderSummary()
  renderQuestions()
}
async function openHearing(item) {
  if (audioMode !== "idle") return
  const version = ++operation
  retryAudio = undefined
  hearing = item
  analysisPending = false
  closedQuestions = false
  by("review-status").textContent = ""
  by("save-status").textContent = ""
  setMode("idle")
  setAudio(undefined)
  render()
  const id = hearing.id
  const saved = await readAudio(id).catch(() => undefined)
  if (version !== operation || hearing.id !== id) return
  setAudio(saved)
  if (embedded && saved && !hearing.turns.length) { retryAudio = saved; setMode("idle", "Запись прикреплена.") }
  render()
}
function mayReplace() {
  return embedded || !hearing.turns.length || confirm("Заменить расшифровку и её разбор новой записью?")
}
async function acceptAudio(file, current, retry = false) {
  if (current !== operation) return
  retryAudio = file
  if (embedded && !retry) {
    hearing.audioJob = crypto.randomUUID()
    hearing.audioName = file.name || "Запись заседания"
    hearing.turns = []
    post({ type: "attachment", name: hearing.audioName })
  }
  if (!hearing.turns.length) { setAudio(file); void persist(file) }
  setMode("transcribing", "Открываю модель речи…")
  try {
    const result = await speech.transcribe(file, message => {
      if (current === operation) by("audio-status").textContent = message
    })
    if (current !== operation) return
    const turns = result.filter(turn => typeof turn.text === "string" && turn.text.trim() &&
      typeof turn.speakerId === "string" && turn.speakerId.trim()).map(turn => ({
      id: hearing.nextId++, speakerId: turn.speakerId, text: turn.text.trim(),
      startMs: turn.startMs, endMs: Math.max(turn.startMs, turn.endMs),
      uncertain: turn.uncertain === true,
    }))
    if (!turns.length) { setMode("idle", "Речь в записи не распознана."); return }
    hearing.turns = turns
    hearing.summary = []
    hearing.questions = []
    hearing.revision++
    retryAudio = undefined
    setAudio(file)
    setMode("idle", "Расшифровка готова.")
    if (turns.some(turn => turn.uncertain)) by("audio-status").textContent += " Проверь говорящих."
    await persist(file)
    render()
    deliverTranscript()
  } catch (error) {
    if (current === operation) setMode("idle", error.name === "AbortError" ? "" : "Не удалось расшифровать. " + error.message)
  }
}
by("audio-file").onchange = event => {
  const file = event.target.files[0]
  event.target.value = ""
  if (file && audioMode === "idle" && mayReplace()) void acceptAudio(file, ++operation)
}
by("record").onclick = async () => {
  if (audioMode === "recording") {
    recorder?.stop()
    by("record").disabled = true
    return
  }
  if (!mayReplace()) return
  const current = ++operation
  setMode("starting", "Запрашиваю доступ к микрофону…")
  try {
    const active = await recordAudio(() => current === operation)
    if (current !== operation) { active.stop(); await active.result; return }
    recorder = active
    setMode("recording")
    const file = await active.result
    if (current === operation) recorder = undefined
    await acceptAudio(file, current)
  } catch (error) {
    if (current === operation) {
      recorder = undefined
      setMode("idle", error.name === "NotAllowedError" ? "Разреши доступ к микрофону или выбери аудиофайл." : "Запись недоступна. Выбери аудиофайл.")
    }
  }
}
by("cancel-audio").onclick = () => {
  operation++
  recorder?.stop()
  recorder = undefined
  speech.cancel()
  setMode("idle", "Операция отменена.")
}
by("retry-audio").onclick = () => { if (retryAudio && audioMode === "idle") void acceptAudio(retryAudio, ++operation, true) }
by("detach").onclick = () => {
  retryAudio = undefined
  by("retry-audio").hidden = true
  setAudio(undefined)
  if (embedded) { hearing.audioName = undefined; post({ type: "detached" }) }
  void persist(null)
  render()
}
by("keep-offline").onclick = async () => {
  const control = by("keep-offline")
  control.disabled = true
  try {
    const ready = await storeOffline(fraction => {
      by("offline-status").textContent = "Сохраняю модель · " + Math.round(100 * fraction) + "%"
    })
    by("offline-status").textContent = ready ? "Модель сохранена на устройстве." : "В этой сборке нет файлов модели."
  } catch { by("offline-status").textContent = "Не удалось сохранить модель. Попробуй ещё раз." }
  finally { control.disabled = false }
}
by("case-title").oninput = event => {
  hearing.title = event.target.value
  by("heading-title").textContent = hearing.title || "Заседание"
  void persist()
}
by("new-hearing").onclick = () => { void openHearing(fresh()) }
by("archive-button").onclick = async () => {
  const current = (await listHearings().catch(() => [])).filter(item => !item.id.startsWith("lecodes-"))
  current.sort((a, b) => b.updated - a.updated)
  const list = current.filter(item => item.title || item.turns.length).map(item => button(
    item.title || "Заседание от " + new Date(item.updated).toLocaleDateString("ru"),
    () => { by("archive-dialog").close(); void openHearing(item) }, "archive-entry",
  ))
  by("archive-list").replaceChildren(...(list.length ? list : [make("p", "Сохранённых заседаний пока нет.", "muted")]))
  by("archive-dialog").showModal()
}
by("add-turn").onclick = () => edit(undefined)
by("edit-form").onsubmit = event => {
  if (event.submitter?.value !== "save") return
  const speakerId = by("edit-speaker").value.trim()
  const text = by("edit-text").value.trim()
  if (!speakerId || !text) { event.preventDefault(); return }
  const role = by("edit-role").value || undefined
  const old = hearing.turns.find(turn => turn.id === editing)
  if (old) Object.assign(old, { speakerId, text, role, uncertain: false })
  else hearing.turns.push({ id: hearing.nextId++, speakerId, role, text })
  updateTranscript()
}
by("filter-open").onclick = () => { closedQuestions = false; renderQuestions() }
by("filter-closed").onclick = () => { closedQuestions = true; renderQuestions() }
by("add-question").onclick = () => {
  for (const id of ["first-source", "second-source"]) by(id).replaceChildren(...hearing.turns.map(turn =>
    new Option(turn.speakerId + " — " + turn.text.slice(0, 65), String(turn.id)),
  ))
  by("second-source").selectedIndex = 1
  by("question-error").textContent = ""
  by("question-text").value = ""
  by("question-dialog").showModal()
}
by("question-form").onsubmit = event => {
  if (event.submitter?.value !== "save") return
  const first = Number(by("first-source").value)
  const second = Number(by("second-source").value)
  const text = by("question-text").value.trim()
  if (first === second || !text) {
    event.preventDefault()
    by("question-error").textContent = first === second ? "Выбери две разные реплики." : "Добавь вопрос."
    return
  }
  hearing.questions.push({
    id: crypto.randomUUID(), turnIds: [first, second], askTurnIds: [first, second], question: text, manual: true,
  })
  closedQuestions = false
  void persist()
  renderQuestions()
}
function localSummary(turns) {
  if (turns.length <= 14) return turns.map(summaryItem)
  const step = turns.length / 14
  return Array.from({ length: 14 }, (_, index) =>
    summaryItem(turns[Math.floor(index * step + step / 2)]),
  )
}
function summaryItem(turn) {
  return { kind: turn.role === "свидетель" ? "Показания" : turn.role || "Реплика",
    text: turn.text, turnIds: [turn.id] }
}
async function runAnalysis(...tasks) {
  const snapshot = hearing
  const revision = hearing.revision
  const current = () => hearing === snapshot && hearing.revision === revision
  analysisPending = true
  render()
  by("review-status").textContent = "Обрабатываю расшифровку…"
  try {
    const turns = hearing.turns.map(({ id, speakerId, text, role }) => ({ id, speakerId, text, role }))
    const report = native
      ? await analyzeHearing({ turns, tasks }, messages => native.createChatCompletion(messages, { nPredict: 768 }))
      : await analyzeRemotely(remoteEndpoint, remoteKey, turns, tasks, new AbortController().signal)
    if (!current()) return
    if (report.summary) hearing.summary = report.summary
    if (report.disagreements) {
      const previous = { revision, questions: hearing.questions }
      const review = questionsForReview(turns, { ...report, revision }, previous)
      const ask = new Map(report.disagreements.map(item => [JSON.stringify([...item.turnIds].sort()), item.askTurnIds]))
      hearing.questions = [...previous.questions.filter(item => item.manual), ...review.questions.map(item => ({
        id: item.id, turnIds: item.turnIds, question: item.question, askTurnIds: ask.get(item.id), closed: item.closed,
      }))]
      closedQuestions = false
    }
    by("review-status").textContent = "Разбор готов."
    void persist()
  } catch (error) {
    if (current()) {
      by("review-status").textContent = error.message
      if (error.status === 401) remoteKey = ""
    }
  } finally {
    if (hearing === snapshot) {
      analysisPending = false
      render()
    }
  }
}
by("summarize").onclick = () => {
  if (native) { void runAnalysis("summary"); return }
  hearing.summary = localSummary(hearing.turns)
  by("review-status").textContent = "Черновик по исходным репликам готов."
  void persist()
  renderSummary()
}
by("analyze").onclick = () => {
  if (native || remoteKey) { void runAnalysis("summary", "disagreements"); return }
  by("access-dialog").showModal()
}
by("access-form").onsubmit = event => {
  if (event.submitter?.value !== "save") return
  remoteKey = by("access-key").value.trim()
  by("access-key").value = ""
  if (remoteKey) void runAnalysis("summary", "disagreements")
}
by("export").onclick = () => {
  const heading = hearing.title ? hearing.title + "\n\n" : ""
  const review = { revision: hearing.revision, questions: hearing.questions.map(item => ({
    ...item, evidence: item.turnIds.map(id => hearing.turns.find(turn => turn.id === id)).filter(Boolean),
    addressees: (item.askTurnIds ?? []).map(id => hearing.turns.find(turn => turn.id === id)?.speakerId).filter(Boolean),
  })) }
  const summary = { revision: hearing.revision, summary: hearing.summary }
  const data = new Blob([heading, meetingText(hearing.turns, hearing.revision, review, summary)], { type: "text/plain;charset=utf-8" })
  const url = URL.createObjectURL(data)
  const link = document.createElement("a")
  link.href = url
  link.download = "razbor-zasedaniya.txt"
  link.click()
  setTimeout(() => URL.revokeObjectURL(url), 1_000)
}
by("demo").onclick = async () => {
  const sample = fresh()
  sample.title = "Учебное заседание"
  sample.turns = [
    { id: 1, speakerId: "Говорящий 1", role: "судья", text: "Исследуем запись с камеры подъезда." },
    { id: 2, speakerId: "Говорящий 2", role: "свидетель", text: "Я видел, что посетитель вышел через дверь со двора." },
    { id: 3, speakerId: "Говорящий 3", role: "ответчик", text: "Посетитель вышел через главный вход. Другой двери он не открывал." },
    { id: 4, speakerId: "Говорящий 1", role: "судья", text: "Вызовем сотрудника охраны на следующее заседание." },
  ]
  sample.nextId = 5
  sample.summary = localSummary(sample.turns)
  sample.questions = [{ id: crypto.randomUUID(), turnIds: [2, 3], askTurnIds: [2, 3], manual: true,
    question: "Через какую дверь вышел посетитель?" }]
  await openHearing(sample)
  void persist()
}

setMode("idle")
render()
const initialId = hearing.id
void listHearings().then(items => {
  if (hearing.id !== initialId || hearing.turns.length || hearing.title || audioMode !== "idle") return
  const saved = items.find(item => item.id === (embedded ? initialId : localStorage.getItem(rememberKey)))
  if (saved) return openHearing(saved)
}).catch(() => { by("save-status").textContent = "Хранилище браузера недоступно. Можно скачать разбор." })
if (!embedded) void loadRemoteMeeting().then(endpoint => { remoteEndpoint = endpoint; render() }).catch(() => {})
if (hash.has("engine") && hash.has("key")) {
  void openNativeMeeting(hash.get("key"), Number(hash.get("engine"))).then(model => { native = model; render() })
    .catch(() => { by("review-status").textContent = "Модель анализа недоступна. Можно сверить расшифровку и добавить вопросы." })
}
