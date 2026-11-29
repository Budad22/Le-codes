import type { Message } from "./dialogue"

type Part = { url: string; size: number; sha?: string }
const resources: Record<string, Part[]> = asset("../../assets/speech-model.json")
const runtime: { script: string; worker: string } = asset("../../assets/device-runtime.json")
const weights = {
  url: "https://huggingface.co/Qwen/Qwen2.5-0.5B-Instruct-GGUF/resolve/9217f5db79a29953eb74d5343926648285ec7e67/qwen2.5-0.5b-instruct-q4_0.gguf",
  size: 428730208, sha: "7671c0c304e6ce5a7fc577bcb12aba01e2c155cc2efd29b2213c95b18edaf6ed",
}
const wasm = {
  url: "https://cdn.jsdelivr.net/npm/@wllama/wllama@2.4.0/esm/single-thread/wllama.wasm", size: 2775862,
  sha: "aced0c759f668e17d618114b8688bf55b32289dbdbd08b6e3254b0bc75838ad5",
}
const alphabet = "ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789+/"
function base64(bytes: Uint8Array) {
  let result = ""
  for (let i = 0; i < bytes.length; i += 3) {
    const n = (bytes[i] << 16) | ((bytes[i + 1] ?? 0) << 8) | (bytes[i + 2] ?? 0)
    result += alphabet[n >>> 18] + alphabet[(n >>> 12) & 63]
      + (i + 1 < bytes.length ? alphabet[(n >>> 6) & 63] : "=") + (i + 2 < bytes.length ? alphabet[n & 63] : "=")
  }
  return result
}

export function deviceInference(onProgress: (text: string) => void) {
  let view: UIWebViewNode | undefined
  let ready = false
  let sequence = 0
  let pending: { id: number; resolve: (data: unknown) => void; reject: (e: Error) => void } | undefined
  function cancel(code = "cancelled") {
    ++sequence
    if (!pending) return
    const job = pending
    pending = undefined
    void view?.postMessage({ type: "cancel", id: job.id }).catch(() => {})
    job.reject(new Error(code))
  }
  function release() {
    cancel()
    const page = view
    view = undefined
    ready = false
    void page?.postMessage({ type: "dispose" }).catch(() => {})
  }
  function mount() {
    release()
    if (!UIWebViewNode.supported) return null
    const page = UIWebViewNode({ bridge: true, externalLinks: "block" }).style({ height: 1, width: 1 })
    view = page
    ready = false
    page.onMessage(({ data }) => {
      if (page !== view || !data || typeof data !== "object" || Array.isArray(data)) return
      if (data.type === "ready") { ready = true; return }
      const job = pending
      if (!job || job.id !== data.id) return
      if (data.type === "progress" && typeof data.text === "string") onProgress(data.text)
      else if (data.type === "result") job.resolve(data.result)
      else if (data.type === "error") job.reject(new Error(String(data.code)))
    })
    page.onLoad(() => { void page.postMessage({ type: "ping" }).catch(() => {}) })
    page.onError(() => { if (view === page) { ready = false; cancel("engine_unavailable") } })
    // A stable origin gives this project's model cache its own storage between screens.
    const html = "<!doctype html><meta charset=utf-8><script>(function boot(){" +
      "if(!window.lecodes){setTimeout(boot,50);return;}" +
      runtime.script.replace(/<\/script/gi, "<\\/script") + "})();</script>"
    void page.loadHtml(html, "https://bai5nuv5.le.codes/").catch(() => { if (view === page) cancel("engine_unavailable") })
    return page
  }

  async function run(input: File | readonly Message[], active: () => boolean): Promise<unknown> {
    const page = view
    if (!page) throw new Error("engine_unavailable")
    const id = ++sequence
    const current = () => id === sequence && page === view && active()
    for (let i = 0; !ready && current() && i < 80; i++) await new Promise<void>(done => setTimeout(done, 100))
    if (!ready || !current()) throw new Error("engine_unavailable")
    let timer: ReturnType<typeof setTimeout> | undefined
    try {
      return await new Promise<unknown>((resolve, reject) => {
        pending = { id, resolve, reject }
        timer = setTimeout(() => { if (pending?.id === id) cancel("device_model_failed") }, 30 * 60_000)
        const send = async () => {
          if (Array.isArray(input)) {
            const turns = (input as readonly Message[]).map((m, index) => ({
              id: index + 1, speakerId: m.speaker === null ? "Голос" : "Участник " + (m.speaker + 1), text: m.text,
            }))
            await page.postMessage({ type: "summary", id, turns, wasm, weights })
            return
          }
          const file = input as File
          if (file.size > 96 * 1024 * 1024) throw new Error("audio_too_large_local")
          // SDK 2.14 keeps picker/recorder files and fetch responses in the same native buffer
          // type. Use its binary reader locally, also on Android where files.write is unavailable.
          const bytes = fetchLocal("assets/brand/protocol.png").bytes.call(file)
          if (bytes.byteLength !== file.size) throw new Error("invalid_audio")
          await page.postMessage({ type: "audio-start", id, size: bytes.length })
          for (let offset = 0; offset < bytes.length; offset += 24576) {
            if (!current()) throw new Error("cancelled")
            await page.postMessage({ type: "audio-chunk", id, offset, data: base64(bytes.subarray(offset, offset + 24576)) })
          }
          if (current()) await page.postMessage({ type: "speech", id, resources, worker: runtime.worker })
        }
        void send().catch(reject)
      })
    } finally {
      if (timer !== undefined) clearTimeout(timer)
      if (pending?.id === id) pending = undefined
    }
  }
  return { mount, run, cancel, release }
}
