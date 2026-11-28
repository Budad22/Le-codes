import { readFileSync } from "node:fs"
import { hearingInput } from "../engine/hearing/analysis.mjs"
import { hearingInference } from "../engine/remote/meeting-server.mjs"

const upstream = process.argv[2] ?? "http://127.0.0.1:18807"
const turns = readFileSync(0, "utf8").trim().split(/\r?\n/u).flatMap((line, index) => {
  const source = /^(Участник \d+|Голос):\s*(.*)$/u.exec(line)
  const text = (source?.[2] ?? line).trim()
  if (!text) return []
  const id = index + 1
  return [{ id, text, speakerId: source?.[1].startsWith("Участник ") ? source[1] : "Голос " + id }]
})
const input = hearingInput({ turns, tasks: ["summary"] })
const summarize = hearingInference({ summaryUpstream: upstream, disagreementUpstream: upstream })
const { summary } = await summarize(input, AbortSignal.timeout(6 * 60_000))
process.stdout.write(summary.map(({ text }) => text).join("\n"))
