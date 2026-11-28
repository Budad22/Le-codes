const topicTask = "meeting-topic-verifier"
const key = "adapter.lora.task_name"

// GGUF stores a string field as key length, key, type 8, value length, value.
// Match the complete typed field to distinguish the two compatible adapter slots.
export async function usesTopicVerifier(file) {
  if (!file) return false
  if (file.name === topicTask + ".gguf") return true
  const bytes = new Uint8Array(await file.slice(0, 65536).arrayBuffer())
  const view = new DataView(bytes.buffer)
  const chars = new TextEncoder()
  const keyBytes = chars.encode(key), valueBytes = chars.encode(topicTask)
  const fieldLength = 8 + keyBytes.length + 4 + 8 + valueBytes.length
  for (let i = 24; i + fieldLength <= bytes.length; i++) {
    if (bytes[i] !== keyBytes.length || view.getBigUint64(i, true) !== BigInt(keyBytes.length)) continue
    if (!keyBytes.every((b, j) => bytes[i + 8 + j] === b)) continue
    const offset = i + 8 + keyBytes.length
    if (view.getUint32(offset, true) === 8 && view.getBigUint64(offset + 4, true) === BigInt(valueBytes.length) &&
        valueBytes.every((b, j) => bytes[offset + 12 + j] === b)) return true
  }
  return false
}
