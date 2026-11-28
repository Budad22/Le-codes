import { timingSafeEqual } from "node:crypto"
import { readFileSync } from "node:fs"
import { createServer } from "node:http"
import { createServer as createHttpsServer } from "node:https"
import { isIPv4 } from "node:net"
import { pathToFileURL } from "node:url"
import { analyze } from "../expectations/meeting.mjs"
import { maxTranscriptBytes, readTranscript, reportForClient } from "./meeting-protocol.mjs"

const binary = 'root ::= "0" | "1"'
const grammar = { pair: binary, resolution: binary, topicPair: "root ::= [0-8]" }
for (const [format, file] of Object.entries({ select: "selector", spans: "spans", verify: "verification" })) {
  grammar[format] = readFileSync(new URL(`../expectations/${file}.gbnf`, import.meta.url), "utf8")
}

export function meetingInference({ upstream, adapterIds = {}, fetchImpl = fetch }) {
  const endpoint = new URL("/v1/chat/completions", upstream)
  if (endpoint.protocol !== "http:" || endpoint.hostname !== "127.0.0.1") {
    throw Error("The inference server must listen on local loopback")
  }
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

export function meetingServer({ token, infer, tls }) {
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
    if (req.url !== "/v1/meeting/disagreements") return send(404, { error: "Not found" })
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
    const signal = AbortSignal.any([abort.signal, AbortSignal.timeout(5 * 60_000)])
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
      let turns
      try { turns = readTranscript(JSON.parse(Buffer.concat(chunks).toString("utf8"))) }
      catch (error) { return send(400, { error: error instanceof SyntaxError ? "Ожидаю JSON с репликами" : error.message }) }
      return send(200, reportForClient(await infer(turns, signal)))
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
  const infer = meetingInference({ upstream: process.env.MEETING_UPSTREAM ?? "http://127.0.0.1:8080", adapterIds })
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
  meetingServer({ token: process.env.MEETING_API_TOKEN, infer, tls }).listen(port, host, () => {
    console.log("Meeting API listening at " + host + ":" + port)
  })
}
