const SpeechJob = model({
  owner: t.int(),
  key: t.string(),
  createdAt: t.float(),
  state: t.string(),
  recording: t.file().optional(),
  lease: t.string().default(""),
  result: t.string().default(""),
  error: t.string().default(""),
})
const AudioTransfer = model({
  audio: t.file(),
  expiresAt: t.float(),
  owner: t.string(),
})
const RecapJob = model({
  owner: t.int(),
  key: t.string(),
  createdAt: t.float(),
  state: t.string(),
  transcript: t.string().default(""),
  lease: t.string().default(""),
  result: t.string().default(""),
})
export const db = defineDb({ SpeechJob, AudioTransfer, RecapJob })
