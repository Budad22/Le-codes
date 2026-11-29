import type { TranscribeAudioFile } from "../contracts/meeting-engine"
import { queueRecognition, recognitionResult, releaseRecognition } from "./contest-asr.server"
import { decodeTurns } from "./transcription"

function rpcError(error: unknown): Error {
  const status = typeof error === "object" && error && "status" in error ? error.status : undefined
  const messages: Record<number, string> = {
    0: "contest_unavailable", 413: "audio_too_large_contest", 429: "server_busy", 503: "contest_unavailable",
  }
  return new Error(typeof status === "number" ? messages[status] ?? "server_unavailable" : "server_unavailable")
}

let previousTranscription = Promise.resolve()

export const contestTranscribe: TranscribeAudioFile = async (file, active = () => true) => {
  if (file.size > 10 * 1024 * 1024) throw new Error("audio_too_large_contest")
  // The queue accepts one pending job per device. Wait for a cancelled upload to be released.
  const job = previousTranscription.then(() => active() ? transcribeRecording(file, active) : [])
  previousTranscription = job.then(() => undefined, () => undefined)
  return job
}

async function transcribeRecording(file: File, active: () => boolean) {
  const key = Date.now().toString(36) + "-" + Math.random().toString(36).slice(2)
  let id: number
  try { id = await queueRecognition(file, key) }
  catch (error) { throw rpcError(error) }
  try {
    const deadline = Date.now() + 45 * 60_000
    while (active() && Date.now() < deadline) {
      let job: Awaited<ReturnType<typeof recognitionResult>>
      try { job = await recognitionResult(id) }
      catch (error) {
        if (!active()) return []
        if (error instanceof RpcError && [0, 429, 502, 503, 504].includes(error.status)) {
          await new Promise<void>(done => { setTimeout(done, 2500) })
          continue
        }
        throw rpcError(error)
      }
      if (!active()) return []
      if (job.state === "done") return decodeTurns(JSON.parse(job.result))
      if (job.state === "failed") throw new Error(job.error)
      await new Promise<void>(done => { setTimeout(done, 2000) })
    }
    if (!active()) return []
    throw new Error("transcription_timeout")
  } finally { await releaseRecognition(id).catch(() => {}) }
}
