import type { TranscribeAudioFile, Turn } from "../contracts/meeting-engine"
import { releaseAudio, stageAudio } from "./audio-relay.server"

const brandAsset: string = asset("../../assets/brand/protocol.png")
const runtimeUrl = brandAsset.replace(/\/brand\/protocol\.png$/, "/speech-runtime.html")
const isDevRuntime = /^http:\/\/(localhost|127\.\d+\.\d+\.\d+|10\.\d+\.\d+\.\d+|192\.168\.\d+\.\d+|172\.(1[6-9]|2\d|3[01])\.\d+\.\d+):\d+\/t\/[\w-]+\/assets\//.test(runtimeUrl)
export const localSpeechAvailable = isDevRuntime && UIWebViewNode.supported
const owner = Array.from({ length: 5 }, () => Math.floor(Math.random() * 0x100000000).toString(36)).join("-")

function record(value: unknown): value is Record<string, unknown> {
  return value !== null && typeof value === "object"
}

export function decodeLocalTurns(value: unknown): Turn[] {
  if (!Array.isArray(value)) throw new Error("invalid_audio")
  return value.flatMap((turn, index) => {
    if (!record(turn) || typeof turn.text !== "string" || !turn.text.trim()) return []
    const startMs = typeof turn.startMs === "number" && Number.isFinite(turn.startMs) && turn.startMs >= 0
      ? turn.startMs : undefined
    const endMs = typeof turn.endMs === "number" && Number.isFinite(turn.endMs) && turn.endMs >= (startMs ?? 0)
      ? turn.endMs : undefined
    return [{
      id: "audio-" + index, text: turn.text.trim(), startMs, endMs,
      speakerId: typeof turn.speakerId === "string" ? turn.speakerId : undefined,
    }]
  })
}

export function localSpeech(onProgress: (text: string) => void) {
  let view: UIWebViewNode | undefined
  let ready = false
  let pending: {
    id: number
    resolve: (turns: Turn[]) => void
    reject: (error: Error) => void
    release: () => void
  } | undefined
  let sequence = 0

  function cancel() {
    const job = pending
    if (!job) return
    pending = undefined
    job.release()
    void view?.postMessage({ type: "cancel", id: job.id }).catch(() => {})
    job.reject(new Error("cancelled"))
  }

  function mount() {
    ready = false
    if (!localSpeechAvailable) return null
    const page = UIWebViewNode({ url: runtimeUrl, bridge: true, externalLinks: "block" })
      .style({ width: "100%", height: 1 })
    view = page
    page.onLoad(() => { void page.postMessage({ type: "ping" }).catch(() => {}) })
    page.onError(() => { ready = false; cancel() })
    page.onMessage(({ data }) => {
      if (page !== view || !record(data)) return
      if (data.type === "ready") { ready = true; return }
      const job = pending
      if (!job || job.id !== data.id) return
      switch (data.type) {
        case "received": job.release(); return
        case "progress":
          if (typeof data.text === "string") onProgress(data.text)
          return
        case "result":
          try { job.resolve(decodeLocalTurns(data.turns)) }
          catch { job.reject(new Error("invalid_audio")) }
          return
        case "error":
          job.reject(new Error(data.code === "model_missing" ? "model_missing" : "invalid_audio"))
      }
    })
    return page
  }

  function clear(id: number) {
    if (pending?.id === id) pending = undefined
  }

  const transcribe: TranscribeAudioFile = async (audio, active = () => true) => {
    if (audio.size > 10 * 1024 * 1024) throw new Error("audio_too_large_dev")
    if (!view || pending) throw new Error("engine_unavailable")
    const page = view
    for (let i = 0; !ready && active() && i < 30; i++) {
      await new Promise<void>(resolve => setTimeout(resolve, 200))
    }
    if (!active()) throw new Error("cancelled")
    if (!ready || page !== view) throw new Error("engine_unavailable")
    const transfer = await stageAudio(audio, owner)
    let released = false
    const release = () => {
      if (released) return
      released = true
      void releaseAudio(transfer.id, owner).catch(() => { released = false })
    }
    const id = ++sequence
    let timeout: ReturnType<typeof setTimeout> | undefined
    try {
      if (!active()) throw new Error("cancelled")
      return await new Promise<Turn[]>((resolve, reject) => {
        pending = { id, resolve, reject, release }
        timeout = setTimeout(() => { if (pending?.id === id) cancel() }, 12 * 60_000)
        void page.postMessage({ type: "transcribe", id, url: transfer.url }).catch(() => {
          reject(new Error("engine_unavailable"))
        })
      })
    } finally {
      clear(id)
      if (timeout !== undefined) clearTimeout(timeout)
      release()
    }
  }

  return { mount, cancel, transcribe }
}
