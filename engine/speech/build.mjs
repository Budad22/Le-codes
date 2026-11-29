import { build } from "esbuild"
import { fileURLToPath } from "node:url"
import { readFile, writeFile } from "node:fs/promises"

const root = fileURLToPath(new URL("../../", import.meta.url))
async function bundle(entry) {
  const result = await build({
    absWorkingDir: root, entryPoints: [entry], bundle: true, format: "iife",
    target: "es2022", minify: true, write: false, legalComments: "inline",
  })
  return result.outputFiles[0].text
}
const notice = await readFile(new URL("./NOTICE.txt", import.meta.url), "utf8")
const script = "/*!\n" + notice + "*/\n" + await bundle("engine/speech/device-runtime.mjs")
const worker = await bundle("tests/engine/local-model/web/public/speech-worker.js")
await writeFile(new URL("../../assets/device-runtime.json", import.meta.url), JSON.stringify({ script, worker }) + "\n")
