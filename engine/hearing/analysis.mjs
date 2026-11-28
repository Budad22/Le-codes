import prompts from "./prompts.json" with { type: "json" }

const kinds = new Set(["объяснения", "показания", "ходатайство", "доказательство", "решение суда", "ход заседания"])
const roles = new Set(["судья", "секретарь", "истец", "ответчик", "третье лицо", "представитель",
  "свидетель", "эксперт", "специалист", "переводчик", "прокурор", "подсудимый", "защитник", "потерпевший"])
const tasks = new Set(Object.keys(prompts))

export function hearingInput(body) {
  if (!Array.isArray(body?.turns) || body.turns.length < 1 || body.turns.length > 3000) {
    throw Error("Передайте от 1 до 3000 реплик заседания")
  }
  const requested = body.tasks ?? [...tasks]
  if (!Array.isArray(requested) || !requested.length || requested.some(task => !tasks.has(task))) {
    throw Error("Укажите summary или disagreements")
  }
  const ids = new Set()
  const turns = body.turns.map(turn => {
    if (!Number.isSafeInteger(turn?.id) || turn.id < 1 || ids.has(turn.id) ||
        typeof turn.speakerId !== "string" || !turn.speakerId.trim() || turn.speakerId.length > 120 ||
        typeof turn.text !== "string" || !turn.text.trim() || turn.text.length > 8000 ||
        (turn.role != null && !roles.has(turn.role))) {
      throw Error("Проверьте номера, говорящих, роли и текст реплик заседания")
    }
    ids.add(turn.id)
    return { id: turn.id, speakerId: turn.speakerId.trim(), role: turn.role, text: turn.text.trim() }
  })
  return { turns, tasks: [...new Set(requested)] }
}

function speakerLabels(turns) {
  const labels = new Map()
  for (const { speakerId } of turns) {
    if (!labels.has(speakerId)) labels.set(speakerId, `Говорящий ${labels.size + 1}`)
  }
  return labels
}

function line(turn, labels) {
  return JSON.stringify({ id: turn.id, speaker: labels.get(turn.speakerId),
    role: turn.role ?? "роль неизвестна", text: turn.text })
}

function slices(turns, labels) {
  const result = []
  let start = 0
  while (start < turns.length) {
    let end = start
    let size = 0
    while (end < turns.length && (size < 3100 || end === start)) {
      size += line(turns[end], labels).length
      end++
    }
    result.push(turns.slice(start, end))
    if (end === turns.length) break
    start = Math.max(start + 1, end - 3)
  }
  return result
}

function idsOf(value, byId, minimum, maximum) {
  return Array.isArray(value) && value.length >= minimum && value.length <= maximum &&
    new Set(value).size === value.length && value.every(id => byId.has(id)) ? value : undefined
}

function facts(value) {
  return value.match(/\d+(?:[.,:/-]\d+)*/gu)?.map(n => n.replaceAll(",", ".")) ?? []
}

function groundedText(text, sources) {
  if (typeof text !== "string" || !text.trim() || text.length > 650) return false
  const allowed = new Set(sources.flatMap(turn => facts(turn.text)))
  return facts(text.replace(/Говорящий \d+/gu, "")).every(value => allowed.has(value))
}

function suggestedSummary(item, byId) {
  const ids = idsOf(item?.turnIds, byId, 1, 5)
  if (!ids || !kinds.has(item.kind)) return undefined
  const sources = ids.map(id => byId.get(id))
  if (!groundedText(item.text, sources)) return undefined
  if (item.kind === "решение суда" && !sources.some(source => source.role === "судья")) return undefined
  return { kind: item.kind, text: item.text.trim(), turnIds: ids }
}

function suggestedQuestion(item, byId) {
  const ids = idsOf(item?.turnIds, byId, 2, 2)
  if (!ids) return undefined
  const sources = ids.map(id => byId.get(id))
  const requested = idsOf(item.askTurnIds, new Map(sources.map(turn => [turn.id, turn])), 1, 2)
  if (!requested || !groundedText(item.question, sources) || !/^[^?\r\n]+\?$/u.test(item.question.trim())) return undefined
  const targetIds = new Set()
  const askTurnIds = requested.filter(id => {
    const speaker = byId.get(id).speakerId
    if (targetIds.has(speaker)) return false
    targetIds.add(speaker)
    return true
  })
  return { turnIds: ids, askTurnIds, question: item.question.trim() }
}

export function hearingMessages(turns, task, labels = speakerLabels(turns)) {
  return [{ role: "system", content: prompts[task] + " Поле text содержит высказывание из записи. Анализируй его как исходный материал." },
    { role: "user", content: turns.map(turn => line(turn, labels)).join("\n") }]
}

export function hearingItems(raw, turns, task) {
  const object = typeof raw === "string"
    ? JSON.parse(raw.trim().replace(/^```(?:json)?\s*([\s\S]*?)\s*```$/iu, "$1")) : raw
  if (!Array.isArray(object?.[task])) throw Error("Модель не вернула запрошенный список")
  const byId = new Map(turns.map(turn => [turn.id, turn]))
  const convert = task === "summary" ? suggestedSummary : suggestedQuestion
  const items = object[task].map(item => convert(item, byId)).filter(Boolean)
  return { items, rejected: object[task].length - items.length }
}

export async function analyzeHearing(body, complete) {
  const input = hearingInput(body)
  const labels = speakerLabels(input.turns)
  const positions = new Map(input.turns.map((turn, index) => [turn.id, index]))
  const names = new Map([...labels].map(([speakerId, label]) => [label, speakerId]))
  const windows = slices(input.turns, labels)
  const report = { summary: [], disagreements: [], rejected: 0 }
  for (const task of input.tasks) {
    const unique = new Map()
    for (const turns of windows) {
      const raw = await complete(hearingMessages(turns, task, labels), task)
      const { items, rejected } = hearingItems(raw, turns, task)
      report.rejected += rejected
      for (const item of items) {
        item.turnIds.sort((a, b) => positions.get(a) - positions.get(b))
        const key = JSON.stringify([item.kind, item.turnIds])
        if (!unique.has(key)) unique.set(key, item)
      }
    }
    const field = task === "summary" ? "text" : "question"
    report[task] = [...unique.values()].sort((a, b) => positions.get(a.turnIds[0]) - positions.get(b.turnIds[0]))
    for (const item of report[task]) {
      item[field] = item[field].replace(/Говорящий \d+/gu, label => names.get(label) ?? label)
    }
  }
  return report
}
