import type { Message } from "./dialogue"

export type TranscriptInput = { file: File; draft?: Message[] }
export type AttachedAudio = { name: string; key: string; file?: File }

const transcripts = new Map<string, TranscriptInput>()
const sessionFiles = new Map<string, AttachedAudio[]>()
let sequence = 0

const directory = (meeting: string) => "sudpom-audio/" + encodeURIComponent(meeting)

export function readTranscriptInput(meeting: string): TranscriptInput | undefined {
  return transcripts.get(meeting)
}

export function setTranscriptInput(meeting: string, input?: TranscriptInput) {
  if (input) transcripts.set(meeting, input)
  else transcripts.delete(meeting)
}

export async function listAudioFiles(meeting: string): Promise<AttachedAudio[]> {
  const temporary = sessionFiles.get(meeting) ?? []
  if (!files.supported) return temporary
  const entries = await files.ls(directory(meeting)).catch(error => {
    if (temporary.length) return []
    throw error
  }) ?? []
  const stored = entries.filter(entry => entry.kind === "file").map(entry => ({
    key: entry.name, name: entry.name.slice(entry.name.indexOf("__") + 2),
  }))
  return [...stored, ...temporary]
}

export async function attachAudioFile(meeting: string, file: File): Promise<AttachedAudio> {
  const name = file.name.replace(/[\\/:*?"<>|\u0000-\u001f]/gu, "_") || "Аудиозапись"
  const key = Date.now() + "-" + (++sequence) + "__" + name
  if (files.supported) {
    const path = directory(meeting) + "/" + key
    try {
      await files.write(path, file)
      return { name, key }
    } catch {
      await files.rm(path).catch(() => {})
    }
  }
  const attached = { name, key, file }
  sessionFiles.set(meeting, [...(sessionFiles.get(meeting) ?? []), attached])
  return attached
}

export function audioFileSource(meeting: string, attachment: AttachedAudio): File | FetchResponse {
  if (attachment.file) return attachment.file
  const response = fetchLocal(directory(meeting) + "/" + attachment.key)
  if (response.status !== 200) throw new Error("audio_file_missing")
  return response
}

export async function detachAudioFile(meeting: string, attachment: AttachedAudio) {
  if (attachment.file) sessionFiles.set(meeting, (sessionFiles.get(meeting) ?? []).filter(item => item.key !== attachment.key))
  else await files.rm(directory(meeting) + "/" + attachment.key)
}

export async function removeMeetingAudio(meeting: string) {
  transcripts.delete(meeting)
  sessionFiles.delete(meeting)
  if (files.supported) await files.rm(directory(meeting), { recursive: true })
}
