import assert from "node:assert/strict"
import { execFile } from "node:child_process"
import { cp, mkdir, mkdtemp, readFile, rm, writeFile } from "node:fs/promises"
import { createServer } from "node:http"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { fileURLToPath } from "node:url"
import { promisify } from "node:util"

const cli = promisify(execFile)
const project = fileURLToPath(new URL("../../", import.meta.url))
const temporary = await mkdtemp(join(tmpdir(), "lecodes-hearing-app-"))
const token = "fixture-disagreement-token-for-local-test"
const liveOrigin = process.env.LECODES_HEARING_LIVE_ORIGIN
const liveKeyFile = process.env.LECODES_HEARING_LIVE_TOKEN_FILE
const liveKey = liveKeyFile ? (await readFile(liveKeyFile, "utf8")).trim() : ""
assert.equal(Boolean(liveOrigin), Boolean(liveKey), "Provide both live endpoint and key file.")
const simulateRecording = process.env.LECODES_TEST_RECORDING === "1"
const job = "1".repeat(32)
const route = "/v1/hearing/analysis"
const procedure = "Суд приступил к исследованию материалов. В журнале сделана отметка о последовательности рассмотрения документов. "
  + "Председательствующий просит обеспечить порядок. В оглашённых материалах есть вопросы, которые будут исследованы после объяснений сторон. "
  + "Секретарь судебного заседания делает отметку о представленных ходатайствах. "
const transcript = [
  "В заявлении указали адрес ответчика, дом 27Б.",
  "Ошибка в адресе. Дом 27.",
  ...Array(6).fill(procedure.trim()),
  "Постановление о назначении судебного заседания не получали, получили только СМС-сообщение.",
  "Расписка имеется о том, что копию постановления о назначении судебного заседания вы сегодня получили в бумажном виде.",
].map((text, index) => ({ text, speakerId: index % 2 ? "clerk" : "witness",
  id: "audio-" + (index + 1), startMs: index * 1000, endMs: (index + 1) * 1000 }))
const [firstSource, secondSource] = transcript.slice(-2)
const addressQuestion = "Какой номер дома в указанном адресе верный: 27Б или 27?"
const noticeQuestion = "Получали ли вы бумажную копию этого документа помимо СМС и, если получали, когда?"
const pickedAudio = join(temporary, "hearing.wav")
const requestLog = []
const failures = []
const server = createServer(async (request, response) => {
  const send = (status, value) => response.writeHead(status, { "Content-Type": "application/json" }).end(JSON.stringify(value))
  try {
    assert.equal(request.headers.authorization, "Bearer " + token)
    const chunks = []
    for await (const chunk of request) chunks.push(chunk)
    const body = Buffer.concat(chunks).toString()
    if (request.url === "/v1/health") return send(200, { ready: true })
    if (request.url === "/v1/transcriptions") {
      assert.equal(request.method, "POST")
      assert.match(request.headers["content-type"], /^multipart\/form-data;/)
      assert.match(body, /filename="recording"/)
      requestLog.push("audio")
      return send(202, { id: job })
    }
    if (request.url === "/v1/transcriptions/" + job) return send(200, { state: "done", turns: transcript })
    if (request.url === route) {
      const input = JSON.parse(body)
      assert.deepEqual(input.tasks, ["disagreements"])
      if (!input.turns.length) return send(400, { error: "Передайте от 1 до 3000 реплик заседания" })
      assert.deepEqual(input.turns, transcript.map(({ text }, index) => ({
        id: index + 1, speakerId: index % 2 ? "speaker-2" : "speaker-1", text,
      })))
      requestLog.push("text")
      return send(200, { summary: [], disagreements: [
        { turnIds: [2, 1], askTurnIds: [2], question: addressQuestion },
        { turnIds: [9, 10], askTurnIds: [9], question: noticeQuestion },
      ], rejected: 0 })
    }
    return send(404, {})
  } catch (cause) {
    failures.push(cause)
    send(500, {})
  }
})

try {
  await new Promise(resolve => server.listen(0, "127.0.0.1", resolve))
  const origin = "http://127.0.0.1:" + server.address().port
  let appDirectory = project
  if (simulateRecording) {
    appDirectory = join(temporary, "project")
    await mkdir(appDirectory)
    for (const file of ["app.json", "main.ts", "src", "assets"]) {
      await cp(join(project, file), join(appDirectory, file), { recursive: true })
    }
    const audioSource = join(appDirectory, "src/ui/audio-input.ts")
    const source = await readFile(audioSource, "utf8")
    await writeFile(audioSource,
      'import { RecorderFixture } from "./recorder-fixture"\n' + source.replaceAll("AudioRecorder", "RecorderFixture"))
    await writeFile(join(appDirectory, "src/ui/recorder-fixture.ts"), `
export class RecorderFixture {
  static readonly supported = true
  addEventListener() {}
  async start() {}
  cancel() {}
  async stop() {
    return { file: await openFilePicker({ accept: "audio/wav" }), duration: 4000 }
  }
}
`)
  }
  const wav = Buffer.alloc(46)
  wav.write("RIFF", 0)
  wav.writeUInt32LE(38, 4)
  wav.write("WAVEfmt ", 8)
  wav.writeUInt32LE(16, 16)
  wav.writeUInt16LE(1, 20)
  wav.writeUInt16LE(1, 22)
  wav.writeUInt32LE(16000, 24)
  wav.writeUInt32LE(32000, 28)
  wav.writeUInt16LE(2, 32)
  wav.writeUInt16LE(16, 34)
  wav.write("data", 36)
  wav.writeUInt32LE(2, 40)
  await writeFile(pickedAudio, wav)

  const steps = [
    { tap: "new-meeting" },
    { tap: "meeting-options" },
    { tap: "analysis-settings" },
    { type: "analysis-origin", text: liveOrigin ?? origin },
    { type: "analysis-token", text: liveKey || token },
    { tap: "connect-analysis", expect: { text: "Участники" } },
    { tap: "screen-back" },
    { tap: "open-audio-input" },
    { tap: "asr-settings" },
    { type: "asr-origin", text: origin },
    { type: "asr-token", text: token },
    { tap: "connect-asr", expect: { text: "Выбрать аудиофайл" } },
    ...(simulateRecording ? [{ tap: "start-recording", expect: { text: "Идёт запись." } }] : []),
    { tap: simulateRecording ? "finish-recording" : "import-audio",
      pick: [pickedAudio], expect: { text: addressQuestion } },
    { expect: { text: transcript[0].text } },
    { expect: { text: transcript[1].text } },
    { tap: "answer-open-question", expect: { text: addressQuestion } },
    { expect: { text: transcript[0].text } },
    { expect: { text: transcript[1].text } },
    { tap: "save-decisions", expect: { text: "Добавьте ответ." } },
    { type: "shared-answer", text: "Верный номер дома 27." },
    { tap: "save-decisions", expect: { text: noticeQuestion } },
    { expect: { text: firstSource.text } },
    { expect: { text: secondSource.text } },
    { type: "shared-answer", text: "Бумажную копию вручили после СМС." },
    { tap: "save-decisions", expect: { text: "Верный номер дома 27." } },
    { expect: { text: "Бумажную копию вручили после СМС." } },
    { tap: "filter-open", expect: { text: "Открытых вопросов нет." } },
    { tap: "screen-back" },
    { tap: "screen-back" },
    { tap: "unfiled-folder" },
    { tap: "folder-entry" },
    { tap: "edit-transcript" },
    { tap: "questions-tab" },
    { tap: "filter-solved", expect: { text: "Верный номер дома 27." } },
    { expect: { text: "Бумажную копию вручили после СМС." } },
  ]
  const flow = join(temporary, "hearing-api.flow.json")
  await writeFile(flow, JSON.stringify({ name: "Audio transcript, API evidence and two saved answers", steps }))
  try {
    const result = await cli("npx", ["--yes", "lecodes-cli@2.14.8", "test", flow, "--wait-network",
      "--artifacts", join(temporary, "artifacts")], { cwd: appDirectory, timeout: 60_000 })
    process.stdout.write(result.stdout)
  } catch (error) {
    const redact = value => liveKey ? value.replaceAll(liveKey, "[key]") : value
    process.stderr.write(redact(error.stdout ?? ""))
    process.stderr.write(redact(error.stderr ?? ""))
    throw new Error("Audio and API scenario failed.")
  }
  assert.deepEqual(failures, [])
  assert.deepEqual(requestLog, liveOrigin ? ["audio"] : ["audio", "text"])
} finally {
  server.close()
  await rm(temporary, { recursive: true, force: true })
}
