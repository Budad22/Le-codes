import { createHash } from "node:crypto"
import { existsSync, statSync } from "node:fs"
import { readdir, readFile, writeFile } from "node:fs/promises"
import { resolve, relative, join } from "node:path"
import { fileURLToPath } from "node:url"

const web = fileURLToPath(new URL(".", import.meta.url))
const speechBytes = ["model.onnx", "weights.q4", "sherpa-onnx-wasm-main-speaker-diarization.data"]
  .map(name => join(web, "public/speech-assets", name))
  .reduce((sum, path) => sum + (existsSync(path) ? statSync(path).size : 0), 0)

async function files(root, dir = root) {
  const list = []
  for (const item of await readdir(dir, { withFileTypes: true })) {
    if (item.name.startsWith(".") || item.name === "meeting-sw.js") continue
    const path = join(dir, item.name)
    if (item.isDirectory()) list.push(...await files(root, path))
    else if (item.isFile()) list.push(relative(root, path).split("\\").join("/"))
  }
  return list.sort()
}

export default {
  define: { __SPEECH_WEIGHT_BYTES__: JSON.stringify(speechBytes) },
  plugins: [{
    name: "meeting-offline-assets",
    async writeBundle(options) {
      const dist = resolve(options.dir)
      const manifest = await files(dist)
      const hash = createHash("sha256")
      for (const path of manifest) hash.update(path).update(await readFile(join(dist, path)))
      const worker = await readFile(join(web, "offline-worker.template"), "utf8")
      hash.update(worker)
      await writeFile(join(dist, "meeting-sw.js"), worker
        .replace("/*ASSET_LIST*/", JSON.stringify(manifest))
        .replace("/*CACHE_ID*/", JSON.stringify(hash.digest("hex").slice(0, 24))))
    },
  }],
  preview: {
    headers: {
      "Cross-Origin-Opener-Policy": "same-origin",
      "Cross-Origin-Embedder-Policy": "credentialless",
    },
  },
}
