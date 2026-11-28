const AudioTransfer = model({
  audio: t.file(),
  expiresAt: t.float(),
  owner: t.string(),
})
const db = defineDb({ AudioTransfer })

function checkLocalDev() {
  const host = request.headers.host ?? ""
  const local = /^(localhost|127\.\d+\.\d+\.\d+|10\.\d+\.\d+\.\d+|192\.168\.\d+\.\d+|172\.(1[6-9]|2\d|3[01])\.\d+\.\d+):\d+$/
  if (!local.test(host)) throw new ApiError(403, "dev_only")
}

export async function stageAudio(audio: File, owner: string) {
  checkLocalDev()
  if (audio.size < 1 || audio.size > 10 * 1024 * 1024 || !/^[a-z0-9-]{20,80}$/.test(owner)) {
    throw new ApiError(400, "invalid_audio")
  }
  const now = Date.now()
  const expired = await db.audioTransfer.where({ expiresAt: { $lt: now } })
  for (const item of expired) await db.audioTransfer.delete(item.id)
  const { id } = await db.audioTransfer.insert({ audio, owner, expiresAt: now + 120_000 })
  const transfer = await db.audioTransfer.where({ id }).first()
  if (!transfer) throw new ApiError(500, "transfer_missing")
  return { id, url: transfer.audio.url }
}

export async function releaseAudio(id: number, owner: string) {
  checkLocalDev()
  const item = await db.audioTransfer.where({ id }).first()
  if (item?.owner === owner) await db.audioTransfer.delete(id)
}
