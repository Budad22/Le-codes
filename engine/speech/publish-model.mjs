import { createHash } from "node:crypto"
import { readFile, writeFile } from "node:fs/promises"
import { homedir } from "node:os"
import { join } from "node:path"

// Upload only prepared model resources. LeCodes serves these immutable blobs to the device.
const root = "tests/engine/local-model/web/public/speech-assets"
const output = "assets/speech-model.json"
const { uuid, apiUrl } = JSON.parse(await readFile(".lecodes/manifest.json", "utf8"))
if (new URL(apiUrl).origin !== "https://le.codes") throw Error("Unexpected LeCodes origin")
const token = process.env.LECODES_TOKEN || JSON.parse(await readFile(join(homedir(), ".lecodes/config.json"), "utf8")).token
const existing = await readFile(output, "utf8").then(JSON.parse, () => ({}))
const manifest = {}
const modelFiles = [
  "LICENSE",
  "asr.json",
  "embedding-range.json",
  "model.onnx",
  "ort-wasm-simd-threaded.mjs",
  "ort-wasm-simd-threaded.wasm",
  "ort.wasm.min.mjs",
  "sherpa-onnx-speaker-diarization.js",
  "sherpa-onnx-wasm-main-speaker-diarization.data",
  "sherpa-onnx-wasm-main-speaker-diarization.js",
  "sherpa-onnx-wasm-main-speaker-diarization.wasm",
  "silero-vad.onnx",
  "tokens.txt",
  "weights.json",
  "weights.q4",
]
for (const name of modelFiles) {
  const bytes = await readFile(join(root, name))
  const parts = []
  for (let i = 0; i < bytes.length; i += 6 * 1024 * 1024) {
    const part = bytes.subarray(i, i + 6 * 1024 * 1024)
    const sha = createHash("sha256").update(part).digest("hex")
    const cached = existing[name]?.find(item => item.sha === sha)
    if (cached) { parts.push(cached); continue }
    const data = new FormData()
    data.append("file", new Blob([part]), "sudpom-" + sha + ".bin")
    const res = await fetch(apiUrl + "/api/projects/" + uuid + "/blobs", {
      method: "POST", headers: { Authorization: "Bearer " + token }, body: data,
    })
    if (!res.ok) throw Error("Model upload " + name + ": " + res.status)
    const { src, size } = await res.json()
    if (!src?.startsWith("/uploads/") || size !== part.length) throw Error("Incomplete model upload")
    parts.push({ url: apiUrl + src, size, sha })
    console.log(name, parts.length)
    existing[name] = parts.concat((existing[name] || []).filter(item => !parts.some(p => p.sha === item.sha)))
    await writeFile(output, JSON.stringify(existing, null, 2) + "\n")
  }
  manifest[name] = parts
}
await writeFile(output, JSON.stringify(manifest, null, 2) + "\n")
