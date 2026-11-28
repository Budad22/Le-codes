import type { Message } from "./dialogue"

export type AudioAttachment = { file: File; transcribed: boolean; draft?: Message[] }

const attachments = new Map<string, AudioAttachment>()

export function readAudioAttachment(meeting: string): AudioAttachment | undefined {
  return attachments.get(meeting)
}

export function setAudioAttachment(meeting: string, attachment?: AudioAttachment) {
  if (attachment) attachments.set(meeting, attachment)
  else attachments.delete(meeting)
}
