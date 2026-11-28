import { Wllama } from "wllama-gpu"
import wasm from "wllama-gpu/esm/wasm/wllama.wasm?url"
import compatWasm from "@wllama/wllama-compat/wasm/wllama.wasm?url"

export async function loadGpu(files, threads, adapter, verifier) {
  const runtime = new Wllama({ default: new URL(wasm, location.href).href }, { suppressNativeLog: true })
  runtime.setCompat({ wasm: new URL(compatWasm, location.href).href })
  const adapters = [adapter, verifier].filter(Boolean)
  try {
    await runtime.loadModel(files, { n_ctx: 4096, n_batch: 128, n_threads: threads,
      ...(adapters.length ? { lora_adapters: adapters.map(blob => ({ blob, scale: 0 })) } : {}) })
  } catch (error) {
    await runtime.exit().catch(() => {})
    throw error
  }
  return {
    exit: () => runtime.exit(),
    async createChatCompletion(messages, options) {
      let output = ""
      await runtime.createChatCompletion({
        messages, temperature: 0, max_tokens: options.nPredict, grammar: options.grammar,
        ...(adapters.length ? { lora: adapters.map((_, id) => ({ id, scale: Number(id === options.adapterId) })) } : {}),
        stream: true, abortSignal: options.abortSignal,
        onData(chunk) {
          const piece = chunk.choices?.[0]?.delta?.content
          if (piece) { output += piece; options.onNewToken() }
        },
      })
      options.abortSignal.throwIfAborted()
      return output
    },
  }
}
