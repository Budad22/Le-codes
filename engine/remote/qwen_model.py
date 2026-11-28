"""Load Qwen3 with its frozen input embedding table optionally kept in host memory."""
from pathlib import Path

import torch
from transformers import AutoConfig, AutoModelForCausalLM


class HostEmbedding(torch.nn.Module):
    def __init__(self, weight):
        super().__init__()
        # Moving token IDs and compact vectors costs far less than moving this table.
        self.register_buffer("weight", weight, persistent=False)

    def forward(self, token_ids):
        return torch.nn.functional.embedding(token_ids.cpu(), self.weight).to(token_ids.device)


def load_qwen(base: Path, *, host_embedding=False):
    options = {"local_files_only": True, "device_map": {"": 0}, "dtype": torch.float16}
    if not host_embedding:
        return AutoModelForCausalLM.from_pretrained(base, **options)

    from accelerate.hooks import remove_hook_from_module
    from safetensors import safe_open

    config = AutoConfig.from_pretrained(base, local_files_only=True)
    if config.model_type != "qwen3" or config.tie_word_embeddings:
        raise ValueError("Host embeddings require separate Qwen3 input weights")
    config.quantization_config["llm_int8_enable_fp32_cpu_offload"] = True
    options["config"] = config
    options["device_map"] = {"model.embed_tokens": "cpu", "model.layers": 0, "model.norm": 0,
                             "model.rotary_emb": 0, "lm_head": 0}
    model = AutoModelForCausalLM.from_pretrained(base, **options)
    with safe_open(base / "model.safetensors", framework="pt", device="cpu") as weights:
        embedding = weights.get_tensor("model.embed_tokens.weight").to(torch.float16)
    # Accelerate's mixed-device hook moves a weight to CUDA before every
    # forward pass. Only the embedding lookup should execute on the CPU.
    model.set_input_embeddings(HostEmbedding(embedding))
    remove_hook_from_module(model, recurse=True)
    model.hf_device_map = {"": 0}
    return model
