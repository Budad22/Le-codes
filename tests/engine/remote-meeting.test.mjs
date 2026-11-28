import assert from "node:assert/strict"
import { once } from "node:events"
import test from "node:test"
import { attachEvidence, transcriptForServer } from "../../engine/remote/meeting-protocol.mjs"
import { meetingInference, meetingServer } from "../../engine/remote/meeting-server.mjs"

test("remote analysis sends only transcript text and restores evidence from the local recording", async t => {
  const turns = [
    { id: 3, speakerId: "Лена", text: "Нужно 20 мест.", startMs: 300, endMs: 800 },
    { id: 8, speakerId: "Павел", text: "Я забронировал 10 мест.", startMs: 900, endMs: 1800 },
  ]
  const remoteTurns = transcriptForServer(turns)
  assert.deepEqual(remoteTurns, [
    { id: 3, speakerId: "Участник 1", text: turns[0].text },
    { id: 8, speakerId: "Участник 2", text: turns[1].text },
  ])
  const infer = meetingInference({
    upstream: "http://127.0.0.1:8080", adapterIds: { select: 0 },
    fetchImpl(_url, { body }) {
      const request = JSON.parse(body)
      const prompt = request.messages.at(-1).content
      assert.doesNotMatch(prompt, /Лена|Павел/)
      if (request.lora[0].scale === 1) {
        return answer('{"issues":[[1,2,"количество"]]}')
      }
      if (request.max_tokens === 240) {
        return answer('{"left":"Нужно 20 мест","right":"забронировал 10 мест","question":"Как разместить всех?"}')
      }
      return answer('{"issues":[]}')
    },
  })
  function answer(content) {
    return Response.json({ choices: [{ finish_reason: "stop", message: { content } }] })
  }
  const token = "A".repeat(40)
  const server = meetingServer({ token, infer }).listen(0, "127.0.0.1")
  t.after(() => server.close())
  await once(server, "listening")
  const endpoint = `http://127.0.0.1:${server.address().port}/v1/meeting/disagreements`
  const origin = "http://127.0.0.1:12345"
  const request = {
    method: "POST", headers: { Origin: origin, Authorization: "Bearer " + token, "Content-Type": "application/json" },
    body: JSON.stringify({ turns: remoteTurns }),
  }
  const disallowed = await fetch(endpoint, { method: "OPTIONS", headers: { Origin: "https://example.com" } })
  assert.equal(disallowed.status, 403)
  const preflight = await fetch(endpoint, { method: "OPTIONS", headers: { Origin: origin } })
  assert.equal(preflight.status, 204)
  assert.equal(preflight.headers.get("access-control-allow-origin"), origin)
  const unauthorized = await fetch(endpoint, { ...request, headers: { ...request.headers, Authorization: "Bearer invalid" } })
  assert.equal(unauthorized.status, 401)
  const response = await fetch(endpoint, request)
  assert.equal(response.status, 200)
  const remote = await response.json()
  assert.deepEqual(remote.candidates[0].turnIds, [3, 8])
  assert.equal(remote.candidates[0].evidence, undefined)
  const local = attachEvidence(remote, turns, 42)
  assert.equal(local.revision, 42)
  assert.deepEqual(local.candidates[0].evidence, turns)
  assert.throws(() => attachEvidence({ ...remote, candidates: [{ ...remote.candidates[0], turnIds: [3, 99] }] }, turns, 42))
})
