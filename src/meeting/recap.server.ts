import { device, verifyWorker } from "./contest-asr.server"
import { db } from "./speech-db.server"

const lifetime = 15 * 60_000

export async function queueRecap(transcript: string, key: string) {
  const owner = device()
  if (!transcript.trim() || transcript.length > 450_000 || !/^[a-z0-9-]{12,80}$/i.test(key)) {
    throw new ApiError(400, "invalid_transcript")
  }
  return ordered("recap-queue", async () => {
    await db.recapJob.where({ createdAt: { $lt: Date.now() - lifetime } }).deleteMany()
    const existing = await db.recapJob.where({ owner, key }).first()
    if (existing) return existing.id
    const active = { state: { $in: ["queued", "running"] } }
    if (await db.recapJob.where({ owner, ...active }).count() || await db.recapJob.where(active).count() >= 6) {
      throw new ApiError(429, "recap_busy")
    }
    const { id } = await db.recapJob.insert({ owner, key, transcript, createdAt: Date.now(), state: "queued" })
    return id
  })
}

export async function recapResult(id: number) {
  const job = await db.recapJob.where({ id, owner: device() }).first()
  if (!job) throw new ApiError(404, "recap_missing")
  return { state: job.state, result: job.result }
}

export async function releaseRecap(id: number) {
  const owner = device()
  await ordered("recap-queue", () => db.recapJob.where({ id, owner }).deleteMany())
}

export async function claimRecap(token: string, lease: string) {
  verifyWorker(token)
  if (!/^[a-f0-9]{32}$/.test(lease)) throw new ApiError(400, "invalid_lease")
  return ordered("recap-queue", async () => {
    await db.recapJob.where({ createdAt: { $lt: Date.now() - lifetime } }).deleteMany()
    const job = await db.recapJob.where({ state: "queued" }).order("id", "asc").first()
    if (!job) return null
    await db.recapJob.update(job.id, { state: "running", lease })
    return { id: job.id, transcript: job.transcript }
  })
}

export async function finishRecap(token: string, id: number, lease: string, result: string) {
  verifyWorker(token)
  if (result.length > 10_000) throw new ApiError(400, "recap_too_long")
  await ordered("recap-queue", () => db.recapJob.where({ id, lease, state: "running" }).updateMany({
    state: result.trim() ? "done" : "failed", transcript: "", result: result.trim(),
  }))
}
