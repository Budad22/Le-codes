import { readFileSync } from "node:fs"
import { hearingInput } from "../engine/hearing/analysis.mjs"
import { reviewDialogue, reviewSchema } from "../engine/hearing/dialogue-review.mjs"
import { hearingInference } from "../engine/remote/meeting-server.mjs"

const upstream = process.argv[2] ?? "http://127.0.0.1:18807"
const source = readFileSync(0, "utf8").trim()
if (source.startsWith('{"version":1,')) {
  const { turns } = hearingInput({ turns: JSON.parse(source).turns, tasks: ["summary"] })
  const url = new URL("/v1/chat/completions", upstream)
  if (url.protocol !== "http:" || url.hostname !== "127.0.0.1") throw Error("Use the local inference server")
  const signal = AbortSignal.timeout(6 * 60_000)
  const report = await reviewDialogue(turns, async (messages, schema = reviewSchema) => {
    const response = await fetch(url, {
      method: "POST", headers: { "Content-Type": "application/json" }, signal,
      body: JSON.stringify({ messages, temperature: 0, max_tokens: 850,
        response_format: { type: "json_schema", schema },
        chat_template_kwargs: { enable_thinking: false } }),
    })
    if (!response.ok) throw Error("Dialogue inference failed")
    const choice = (await response.json()).choices?.[0]
    if (choice?.finish_reason !== "stop" || typeof choice.message?.content !== "string") {
      throw Error("Incomplete dialogue review")
    }
    return choice.message.content
  })
  process.stdout.write(JSON.stringify(report))
} else {
  const turns = source.split(/\r?\n/u).flatMap((line, index) => {
    const label = /^(Участник \d+|Голос):\s*(.*)$/u.exec(line)
    const text = (label?.[2] ?? line).trim()
    if (!text) return []
    const id = index + 1
    return [{ id, text, speakerId: label?.[1].startsWith("Участник ") ? label[1] : "Голос " + id }]
  })
  const input = hearingInput({ turns, tasks: ["summary"] })
  const summarize = hearingInference({ summaryUpstream: upstream, disagreementUpstream: upstream })
  const { summary } = await summarize(input, AbortSignal.timeout(6 * 60_000))
  process.stdout.write(summary.map(({ text }) => text).join("\n"))
}
