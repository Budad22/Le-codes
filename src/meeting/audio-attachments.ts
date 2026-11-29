import type { Message } from "./dialogue"

export type TranscriptInput = { file: File; draft?: Message[] }
export type AttachedAudio = { name: string; key: string; file?: File }

export const audioAccept = "audio/*,.wav,.mp3,.m4a,.ogg,.webm,.flac,.aac"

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
  if (!files.supported) return sessionFiles.get(meeting) ?? []
  const entries = await files.ls(directory(meeting)) ?? []
  return entries.filter(entry => entry.kind === "file").map(entry => ({
    key: entry.name, name: entry.name.slice(entry.name.indexOf("__") + 2),
  }))
}

export async function attachAudioFile(meeting: string, file: File): Promise<AttachedAudio> {
  const name = file.name.replace(/[\\/:*?"<>|\u0000-\u001f]/gu, "_") || "Аудиозапись"
  const key = Date.now() + "-" + (++sequence) + "__" + name
  if (files.supported) {
    await files.write(directory(meeting) + "/" + key, file)
    return { name, key }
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
  if (files.supported) await files.rm(directory(meeting) + "/" + attachment.key)
  else sessionFiles.set(meeting, (sessionFiles.get(meeting) ?? []).filter(item => item.key !== attachment.key))
}

export async function removeMeetingAudio(meeting: string) {
  transcripts.delete(meeting)
  sessionFiles.delete(meeting)
  if (files.supported) await files.rm(directory(meeting), { recursive: true })
}
