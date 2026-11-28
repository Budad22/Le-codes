"""Run a local CUDA Qwen3 checkpoint with optional PEFT adapters behind the meeting API."""
import argparse
from contextlib import nullcontext
from http.server import BaseHTTPRequestHandler, HTTPServer
import json
from pathlib import Path
import re
from urllib.parse import urlsplit

import torch
from peft import PeftModel
from transformers import AutoModelForCausalLM, AutoTokenizer

from qwen_model import load_qwen


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--base", type=Path, required=True)
    parser.add_argument("--adapter", type=Path, action="append", default=[])
    parser.add_argument("--port", type=int, default=8080)
    parser.add_argument("--host-embedding", action="store_true")
    parser.add_argument("--device", choices=("cuda", "cpu"), default="cuda")
    parser.add_argument("--max-tokens", type=int, default=1100)
    args = parser.parse_args()
    if args.max_tokens < 1:
        parser.error("--max-tokens must be positive")
    if args.device == "cpu":
        if args.host_embedding:
            parser.error("--host-embedding requires CUDA")
        torch.set_num_threads(2)
        torch.set_num_interop_threads(1)
    elif not torch.cuda.is_available():
        raise RuntimeError("CUDA required")

    tokenizer = AutoTokenizer.from_pretrained(args.base, local_files_only=True)
    if args.device == "cpu":
        model = AutoModelForCausalLM.from_pretrained(args.base, local_files_only=True, dtype=torch.float32)
        adapter_options = {"torch_device": "cpu"}
    else:
        model = load_qwen(args.base, host_embedding=args.host_embedding)
        adapter_options = {}
    if args.adapter:
        model = PeftModel.from_pretrained(model, args.adapter[0], adapter_name="0", **adapter_options)
        for i, adapter in enumerate(args.adapter[1:], 1):
            model.load_adapter(adapter, adapter_name=str(i), **adapter_options)
    if args.device == "cpu" and any(parameter.device.type != "cpu" for parameter in model.parameters()):
        raise RuntimeError("CPU inference requires all model parameters on the CPU")
    model.eval()

    def completion(payload):
        ids = tokenizer.apply_chat_template(payload["messages"], add_generation_prompt=True,
                                             enable_thinking=False, return_dict=False, return_tensors="pt").to(args.device)
        selected = [entry["id"] for entry in payload.get("lora", []) if entry["scale"] == 1]
        if len(selected) > 1 or any(not isinstance(i, int) or not 0 <= i < len(args.adapter) for i in selected):
            raise ValueError("Invalid adapter")
        if selected:
            model.set_adapter(str(selected[0]))
        adapter_context = model.disable_adapter() if args.adapter and not selected else nullcontext()
        grammar = payload.get("grammar", "")
        digits = ("01" if grammar == 'root ::= "0" | "1"'
                  else "012345678" if grammar == "root ::= [0-8]" else "")
        with torch.inference_mode(), adapter_context:
            if digits:
                options = [tokenizer.encode(digit, add_special_tokens=False) for digit in digits]
                if any(len(option) != 1 for option in options):
                    raise RuntimeError("Expected single-token labels")
                logits = model(input_ids=ids, use_cache=False, logits_to_keep=1).logits[0, -1]
                return digits[int(logits[[option[0] for option in options]].argmax())], "stop"
            maximum = min(args.max_tokens, int(payload["max_tokens"]))
            tokens = model.generate(input_ids=ids, attention_mask=torch.ones_like(ids), do_sample=False,
                                    max_new_tokens=maximum, pad_token_id=tokenizer.eos_token_id)[0, ids.shape[1]:]
        text = tokenizer.decode(tokens, skip_special_tokens=True).strip()
        text = re.sub(r"^\x60{3}(?:json)?\s*|\s*\x60{3}$", "", text, flags=re.I)
        if grammar:
            # The HF backend does not apply a llama.cpp grammar. Accept only
            # complete JSON and let the meeting engine validate the fields.
            try:
                text = json.dumps(json.loads(text), ensure_ascii=False)
            except json.JSONDecodeError:
                return "", "invalid"
        return text, "stop" if len(tokens) < maximum else "length"

    class Handler(BaseHTTPRequestHandler):
        def log_message(self, *_):
            pass

        def send(self, status, body):
            encoded = json.dumps(body, ensure_ascii=False).encode("utf8")
            self.send_response(status)
            self.send_header("Content-Type", "application/json")
            self.send_header("Content-Length", str(len(encoded)))
            self.end_headers()
            self.wfile.write(encoded)

        def do_GET(self):
            if urlsplit(self.path).path == "/health":
                self.send(200, {"status": "ok"})
            else:
                self.send(404, {"error": "Not found"})

        def do_POST(self):
            if self.path != "/v1/chat/completions":
                return self.send(404, {"error": "Not found"})
            try:
                size = int(self.headers.get("Content-Length", 0))
                if not 0 < size <= 512 * 1024:
                    return self.send(413, {"error": "Invalid size"})
                text, status = completion(json.loads(self.rfile.read(size)))
                return self.send(200, {"choices": [{"finish_reason": status, "message": {"content": text}}]})
            except (BrokenPipeError, ConnectionResetError):
                return
            except Exception as error:
                print("Inference failed:", type(error).__name__, flush=True)
                return self.send(500, {"error": "Inference failed"})

    with HTTPServer(("127.0.0.1", args.port), Handler) as server:
        print(f"Qwen {args.device.upper()} backend ready", args.port, flush=True)
        server.serve_forever()


if __name__ == "__main__":
    main()
