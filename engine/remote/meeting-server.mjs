import { timingSafeEqual } from "node:crypto"
import { readFileSync } from "node:fs"
import { createServer } from "node:http"
import { createServer as createHttpsServer } from "node:https"
import { isIPv4 } from "node:net"
import { pathToFileURL } from "node:url"
import { analyze } from "../expectations/meeting.mjs"
import { analyzeHearing, hearingInput } from "../hearing/analysis.mjs"
import { maxTranscriptBytes, readTranscript, reportForClient } from "./meeting-protocol.mjs"

const binary = 'root ::= "0" | "1"'
const grammar = { pair: binary, resolution: binary, topicPair: "root ::= [0-8]" }
for (const [format, file] of Object.entries({ select: "selector", spans: "spans", verify: "verification" })) {
  grammar[format] = readFileSync(new URL(`../expectations/${file}.gbnf`, import.meta.url), "utf8")
}

function localEndpoint(upstream) {
  const endpoint = new URL("/v1/chat/completions", upstream)
  if (endpoint.protocol !== "http:" || endpoint.hostname !== "127.0.0.1") {
    throw Error("The inference server must listen on local loopback")
  }
  return endpoint
}

export function meetingInference({ upstream, adapterIds = {}, fetchImpl = fetch }) {
  const endpoint = localEndpoint(upstream)
  if (Object.values(adapterIds).some(id => !Number.isSafeInteger(id) || id < 0)) {
    throw Error("Adapter IDs must be nonnegative integers")
  }
  return (turns, signal) => analyze(turns, 1, async (messages, { format, maxTokens }) => {
    const loaded = [...new Set(Object.values(adapterIds))]
    const response = await fetchImpl(endpoint, {
      method: "POST", headers: { "Content-Type": "application/json" }, signal,
      body: JSON.stringify({ messages, grammar: grammar[format], temperature: 0, max_tokens: maxTokens,
        chat_template_kwargs: { enable_thinking: false },
        ...(loaded.length ? { lora: loaded.map(id => ({ id, scale: Number(id === adapterIds[format]) })) } : {}) }),
    })
    if (!response.ok) throw Error("Inference failed")
    const choice = (await response.json()).choices?.[0]
    if (choice?.finish_reason !== "stop" || typeof choice.message?.content !== "string") {
      throw Error("Inference returned an incomplete response")
    }
    return choice.message.content
  }, { selector: true, topicVerifier: adapterIds.topicPair != null, includeResolved: true })
}

export function hearingInference({ summaryUpstream, disagreementUpstream, adapterIds = {}, reviewDisagreements = false, fetchImpl = fetch }) {
  const endpoints = { summary: localEndpoint(summaryUpstream), disagreements: localEndpoint(disagreementUpstream) }
  if (Object.entries(adapterIds).some(([task, id]) => !Object.hasOwn(endpoints, task) || !Number.isSafeInteger(id) || id < 0)) {
    throw Error("Configure numeric adapter IDs for summary or disagreements")
  }
  return (input, signal) => analyzeHearing(input, async (messages, task, { binary: review = false } = {}) => {
    const adapter = review ? undefined : adapterIds[task]
    const response = await fetchImpl(endpoints[task], {
      method: "POST", headers: { "Content-Type": "application/json" }, signal,
      body: JSON.stringify({ messages, temperature: 0, max_tokens: review ? 8 : 768,
        ...(review ? { grammar: binary } : { response_format: { type: "json_object" } }),
        chat_template_kwargs: { enable_thinking: false },
        ...(adapter != null ? { lora: [{ id: adapter, scale: 1 }] } : {}) }),
    })
    if (!response.ok) throw Error("Hearing inference failed")
    const choice = (await response.json()).choices?.[0]
    if (choice?.finish_reason !== "stop" || typeof choice.message?.content !== "string") {
      throw Error("Hearing inference returned an incomplete response")
    }
    return review ? choice.message.content.trim() : choice.message.content
  }, { reviewDisagreements })
}

export function meetingServer({ token, infer, inferHearing, tls }) {
  if (typeof token !== "string" || token.length < 32) throw Error("Configure a private API token")
  const expected = Buffer.from("Bearer " + token)
  let active = false
  async function handle(req, res) {
    const origin = req.headers.origin
    const send = (status, value) => {
      if (!res.destroyed) res.writeHead(status, {
        "Content-Type": "application/json; charset=utf-8", "Cache-Control": "no-store",
      }).end(value == null ? undefined : JSON.stringify(value))
    }
    const summary = req.url === "/v1/hearing/summary"
    const hearing = (summary || req.url === "/v1/hearing/analysis") && typeof inferHearing === "function"
    if (!hearing && req.url !== "/v1/meeting/disagreements") return send(404, { error: "Not found" })
    if (origin) {
      if (!/^http:\/\/127\.0\.0\.1:\d{1,5}$/u.test(origin)) return send(403, { error: "Origin denied" })
      res.setHeader("Access-Control-Allow-Origin", origin)
      res.setHeader("Access-Control-Allow-Headers", "Content-Type, Authorization")
      res.setHeader("Access-Control-Allow-Methods", "POST, OPTIONS")
      res.setHeader("Vary", "Origin")
    }
    if (req.method === "OPTIONS") return send(204)
    if (req.method !== "POST") return send(405, { error: "Method not allowed" })
    const authorization = Buffer.from(req.headers.authorization ?? "")
    if (authorization.length !== expected.length || !timingSafeEqual(authorization, expected)) {
      return send(401, { error: "Проверьте ключ сервера" })
    }
    if (active) return send(429, { error: "Сервер уже анализирует разговор. Повторите позже." })
    if (!/^application\/json(?:\s*;|$)/iu.test(req.headers["content-type"] ?? "")) {
      return send(415, { error: "Требуется JSON" })
    }
    if (Number(req.headers["content-length"]) > maxTranscriptBytes) {
      return send(413, { error: "Расшифровка слишком большая" })
    }
    active = true
    const abort = new AbortController()
    res.once("close", () => abort.abort())
    const signal = AbortSignal.any([abort.signal, AbortSignal.timeout((hearing ? 15 : 5) * 60_000)])
    try {
      let bytes = 0
      const chunks = []
      // Keep the HTTP socket open long enough to return a meaningful 413.
      for await (const chunk of req.iterator({ destroyOnReturn: false })) {
        bytes += chunk.length
        if (bytes > maxTranscriptBytes) {
          req.resume()
          return send(413, { error: "Расшифровка слишком большая" })
        }
        chunks.push(chunk)
      }
      let input
      try {
        const body = JSON.parse(Buffer.concat(chunks).toString("utf8"))
        input = hearing ? hearingInput(summary ? { ...body, tasks: ["summary"] } : body) : readTranscript(body)
      }
      catch (error) { return send(400, { error: error instanceof SyntaxError ? "Ожидаю JSON с репликами" : error.message }) }
      if (!hearing) return send(200, reportForClient(await infer(input, signal)))
      const result = await inferHearing(input, signal)
      return send(200, summary ? { summary: result.summary, rejected: result.rejected } : result)
    } catch {
      return send(signal.aborted ? 504 : 502, { error: signal.aborted
        ? "Время анализа истекло" : "Модель на сервере не закончила анализ" })
    } finally {
      active = false
    }
  }
  return tls ? createHttpsServer(tls, handle) : createServer(handle)
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  const adapterIds = JSON.parse(process.env.MEETING_ADAPTERS ?? "{}")
  const upstream = process.env.MEETING_UPSTREAM ?? "http://127.0.0.1:8080"
  const infer = meetingInference({ upstream, adapterIds })
  const inferHearing = hearingInference({ summaryUpstream: process.env.HEARING_SUMMARY_UPSTREAM ?? upstream,
    disagreementUpstream: process.env.HEARING_DISAGREEMENTS_UPSTREAM ?? upstream,
    reviewDisagreements: process.env.HEARING_VERIFY_DISAGREEMENTS === "1",
    adapterIds: JSON.parse(process.env.HEARING_ADAPTERS ?? "{}") })
  const port = Number(process.env.MEETING_API_PORT ?? 18740)
  const host = process.env.MEETING_API_BIND ?? "127.0.0.1"
  let tls
  if (host !== "127.0.0.1") {
    const [first, second] = host.split(".").map(Number)
    if (!isIPv4(host) || first !== 100 || second < 64 || second > 127) {
      throw Error("Bind only to loopback or an IPv4 address in the tailnet range")
    }
    tls = { cert: readFileSync(process.env.MEETING_TLS_CERT), key: readFileSync(process.env.MEETING_TLS_KEY) }
  }
  meetingServer({ token: process.env.MEETING_API_TOKEN, infer, inferHearing, tls }).listen(port, host, () => {
    console.log("Hearing analysis API listening at " + host + ":" + port)
  })
}
