import { appendFile, readFile } from "node:fs/promises"
import { parseArgs } from "node:util"
import { hearingInference } from "../../../engine/remote/meeting-server.mjs"
import { acceptanceCases, longCases } from "./acceptance-cases.mjs"
import { cases as examples } from "./cases.mjs"
import { blindReviewCases, reviewCases } from "./review-cases.mjs"
import { summaryCases } from "./summary-cases.mjs"

const { values } = parseArgs({ options: {
  output: { type: "string" }, upstream: { type: "string", default: "http://127.0.0.1:18080" },
  cases: { type: "string" }, summaryAdapter: { type: "string" }, disagreementAdapter: { type: "string" },
  suite: { type: "string", default: "primary" },
  task: { type: "string" }, reportOnly: { type: "boolean" }, review: { type: "boolean" },
} })
if (!values.output) throw Error("Provide --output with a JSONL path")
const suites = { primary: examples, review: reviewCases, blind: blindReviewCases, acceptance: acceptanceCases,
  long: longCases, summary: summaryCases }
if (!Object.hasOwn(suites, values.suite)) throw Error("Choose a suite: " + Object.keys(suites).join(", "))
const cases = values.cases ? JSON.parse(await readFile(values.cases, "utf8")) : suites[values.suite]
const tasks = values.task ? [values.task] : ["summary", "disagreements"]
const adapterIds = {}
if (values.summaryAdapter != null) adapterIds.summary = Number(values.summaryAdapter)
if (values.disagreementAdapter != null) adapterIds.disagreements = Number(values.disagreementAdapter)
const infer = hearingInference({ summaryUpstream: values.upstream, disagreementUpstream: values.upstream, adapterIds,
  reviewDisagreements: values.review })
const existing = await readFile(values.output, "utf8").catch(error => {
  if (error.code !== "ENOENT") throw error
  return ""
})
const rows = existing.trim().split("\n").filter(Boolean).map(line => JSON.parse(line))
const finished = new Set(rows.map(row => `${row.id}/${row.task}`))
for (const entry of cases) {
  for (const task of tasks) {
    if (values.reportOnly || finished.has(`${entry.id}/${task}`) || !Array.isArray(entry.expected[task])) continue
    const start = performance.now()
    let row
    try {
      const report = await infer({ turns: entry.turns, tasks: [task] }, AbortSignal.timeout(120_000))
      row = { id: entry.id, task, items: report[task], rejected: report.rejected }
    } catch (error) {
      row = { id: entry.id, task, items: [], rejected: 0, error: error.message }
    }
    row.seconds = Math.round((performance.now() - start) / 10) / 100
    await appendFile(values.output, JSON.stringify(row) + "\n", "utf8")
    rows.push(row)
    console.log(task, entry.id, row.items.length, row.error ?? "")
  }
}

const expected = new Map(cases.map(entry => [entry.id, entry.expected]))
const forbidden = new Map(cases.map(entry => [entry.id, entry.forbidden ?? []]))
for (const task of tasks) {
  const count = { cases: 0, expected: 0, correct: 0, items: 0, extra: 0, rejected: 0, failure: 0 }
  if (task === "disagreements") Object.assign(count, { controls: 0, flaggedControls: 0, evidenceMatches: 0 })
  else if (task === "summary") count.flaggedClaims = 0
  for (const row of rows.filter(row => row.task === task)) {
    const gold = expected.get(row.id)?.[task]
    if (!gold) continue
    count.cases++
    count.expected += gold.length
    count.items += row.items.length
    count.rejected += row.rejected
    if (row.error) count.failure++
    const used = new Set()
    if (task === "summary") {
      count.flaggedClaims += row.items.filter(item => forbidden.get(row.id).some(rule =>
        (!rule.kind || item.kind === rule.kind) && new RegExp(rule.pattern, "iu").test(item.text))).length
      for (const label of gold) {
        const index = row.items.findIndex(item => item.turnIds.includes(label.id) &&
          (!label.kind || label.kind === item.kind) && new RegExp(label.pattern, "iu").test(item.text))
        if (index !== -1) { count.correct++; used.add(index) }
      }
    } else {
      if (!gold.length) {
        count.controls++
        if (row.items.length) count.flaggedControls++
      }
      for (const label of gold) {
        const samePair = item => item.turnIds.length === label.ids.length && label.ids.every(id => item.turnIds.includes(id))
        if (row.items.some(samePair)) count.evidenceMatches++
        const index = row.items.findIndex((item, i) => !used.has(i) && samePair(item) &&
          (!label.ask || item.askTurnIds.every(id => label.ask.includes(id))) && new RegExp(label.pattern, "iu").test(item.question))
        if (index !== -1) { count.correct++; used.add(index) }
      }
    }
    count.extra += row.items.length - used.size
  }
  console.log(JSON.stringify({ task, ...count }))
}
