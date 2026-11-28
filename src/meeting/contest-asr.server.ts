import { db } from "./speech-db.server"

const maxBytes = 10 * 1024 * 1024
const maxWait = 50 * 60_000

type ResultTurn = { id: string; text: string; speakerId?: string; startMs: number; endMs: number }

function workerToken() {
  try {
    const token = env.ASR_WORKER_TOKEN
    if (/^[a-zA-Z0-9_-]{32,128}$/.test(token)) return token
  } catch { /* LeCodes throws on reads of undeclared secrets. */ }
  throw new ApiError(503, "asr_not_configured")
}

export function verifyWorker(provided: string) {
  const expected = workerToken()
  let diff = provided.length ^ expected.length
  for (let i = 0; i < expected.length; i++) diff |= expected.charCodeAt(i) ^ (provided.charCodeAt(i) || 0)
  if (diff !== 0) throw new ApiError(403, "invalid_worker_key")
}

export function device() {
  if (request.session === undefined) throw new ApiError(401, "device_required")
  return request.session
}

async function purgeExpired() {
  return db.speechJob.where({ createdAt: { $lt: Date.now() - maxWait } }).deleteMany()
}

export async function queueRecognition(recording: File, key: string) {
  workerToken()
  const owner = device()
  if (recording.size < 1 || recording.size > maxBytes || !/^[a-z0-9-]{12,80}$/i.test(key)) {
    throw new ApiError(recording.size > maxBytes ? 413 : 400, "invalid_recording")
  }
  return ordered("speech-queue", async () => {
    await purgeExpired()
    const existing = await db.speechJob.where({ owner, key }).first()
    if (existing) return existing.id
    const inProgress = await db.speechJob.where({ owner, state: { $in: ["queued", "running"] } }).count()
    const waiting = await db.speechJob.where({ state: { $in: ["queued", "running"] } }).count()
    if (inProgress || waiting >= 8) throw new ApiError(429, "asr_busy")
    const { id } = await db.speechJob.insert({ owner, key, createdAt: Date.now(), recording, state: "queued" })
    return id
  })
}

export async function recognitionResult(id: number) {
  const job = await db.speechJob.where({ id, owner: device() }).first()
  if (!job) throw new ApiError(404, "asr_job_missing")
  return { state: job.state, result: job.result, error: job.error }
}

export async function releaseRecognition(id: number) {
  const owner = device()
  await ordered("speech-queue", () => db.speechJob.where({ id, owner }).deleteMany())
}

export async function claimRecording(token: string, lease: string) {
  verifyWorker(token)
  if (!/^[a-f0-9]{32}$/.test(lease)) throw new ApiError(400, "invalid_lease")
  return ordered("speech-queue", async () => {
    await purgeExpired()
    const job = await db.speechJob.where({ state: "queued" }).order("id", "asc").first()
    if (!job?.recording) return null
    const claimed = await db.speechJob.where({ id: job.id, state: "queued" }).updateMany({ state: "running", lease })
    return claimed ? { id: job.id, url: job.recording.url } : null
  })
}

export async function finishRecording(token: string, id: number, lease: string, turns: ResultTurn[], error: string) {
  verifyWorker(token)
  if (turns.length > 3000 || turns.some(turn => !turn.text.trim() || turn.text.length > 4000
    || turn.startMs < 0 || turn.endMs < turn.startMs || turn.endMs > 90 * 60_000)) {
    throw new ApiError(400, "invalid_transcript")
  }
  const result = JSON.stringify(turns)
  if (result.length > 2_000_000) throw new ApiError(413, "transcript_too_large")
  await ordered("speech-queue", async () => {
    const job = await db.speechJob.where({ id, state: "running", lease }).first()
    if (!job) return
    await db.speechJob.update(id, {
      recording: null,
      lease: "",
      state: error ? "failed" : "done",
      result: error ? "" : result,
      error: /^[a-z_]{1,32}$/.test(error) ? error : error ? "processing_failed" : "",
    })
  })
}
