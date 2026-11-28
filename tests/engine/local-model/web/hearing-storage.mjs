const database = new Promise((resolve, reject) => {
  const request = indexedDB.open("lecodes-hearings", 1)
  request.onupgradeneeded = () => {
    request.result.createObjectStore("cases", { keyPath: "id" })
    request.result.createObjectStore("audio")
  }
  request.onsuccess = () => resolve(request.result)
  request.onerror = () => reject(request.error)
})

async function read(store, key) {
  const db = await database
  const table = db.transaction(store).objectStore(store)
  return new Promise((resolve, reject) => {
    const request = key == null ? table.getAll() : table.get(key)
    request.onsuccess = () => resolve(request.result)
    request.onerror = () => reject(request.error)
  })
}

export async function saveHearing(hearing, audio) {
  const snapshot = structuredClone(hearing)
  const db = await database
  const update = audio !== undefined
  const transaction = db.transaction(update ? ["cases", "audio"] : ["cases"], "readwrite")
  const completion = new Promise((resolve, reject) => {
    transaction.oncomplete = resolve
    transaction.onabort = () => reject(transaction.error)
  })
  transaction.objectStore("cases").put(snapshot)
  if (update) {
    const media = transaction.objectStore("audio")
    if (audio) media.put(audio, snapshot.id)
    else media.delete(snapshot.id)
  }
  return completion
}

export const listHearings = () => read("cases")
export const readAudio = id => read("audio", id)
