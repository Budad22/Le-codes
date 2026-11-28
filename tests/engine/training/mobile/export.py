"""Export the trained pair classifier and verify int8 logits against PyTorch on real inputs."""
import argparse
import json
import shutil
from pathlib import Path

import numpy as np
import onnxruntime as ort
import torch
from onnxruntime.quantization import QuantType, quantize_dynamic
from transformers import AutoModelForSequenceClassification, AutoTokenizer


class Logits(torch.nn.Module):
    def __init__(self, model):
        super().__init__()
        self.model = model

    def forward(self, input_ids, attention_mask, token_type_ids):
        return self.model(input_ids=input_ids, attention_mask=attention_mask,
                          token_type_ids=token_type_ids).logits


if __name__ == "__main__":
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("model", type=Path)
    parser.add_argument("out", type=Path)
    args = parser.parse_args()
    args.out.mkdir(exist_ok=True, parents=True)
    tokenizer = AutoTokenizer.from_pretrained(args.model, local_files_only=True)
    model = Logits(AutoModelForSequenceClassification.from_pretrained(
        args.model, local_files_only=True, attn_implementation="eager")).eval()
    inputs = tokenizer(["Первая позиция: Три экземпляра. Вторая позиция: Отправим два.",
                        "Первая позиция: После обеда. Вторая позиция: Мы ждём утром."],
                       ["После ответа: — Между: — До: —"]*2, return_tensors="pt", padding=True)
    names = ["input_ids", "attention_mask", "token_type_ids"]
    floating = args.out / "float.onnx"
    quantized = args.out / "model.onnx"
    with torch.no_grad():
        reference = model(*(inputs[n] for n in names)).numpy()
        torch.onnx.export(model, tuple(inputs[n] for n in names), str(floating),
                          input_names=names, output_names=["logits"], opset_version=17, dynamo=False,
                          dynamic_axes={**{n:{0:"batch",1:"sequence"} for n in names},
                                        "logits":{0:"batch"}})
    quantize_dynamic(str(floating), str(quantized), weight_type=QuantType.QUInt8,
                     op_types_to_quantize=["MatMul","Gemm","Gather"])
    runtime = ort.InferenceSession(str(quantized), providers=["CPUExecutionProvider"])
    actual = runtime.run(["logits"], {n:inputs[n].numpy() for n in names})[0]
    if not np.isfinite(actual).all() or actual.shape != reference.shape:
        raise ValueError("Ошибка проверки квантованного графа")
    for name in ["tokenizer.json","tokenizer_config.json","meeting.json"]:
        shutil.copyfile(args.model/name,args.out/name)
    floating.unlink()
    print(json.dumps({"onnx_bytes":quantized.stat().st_size,
                      "max_abs_logit_error":float(np.abs(actual-reference).max()),
                      "same_top_classes":bool(np.all(actual.argmax(1)==reference.argmax(1)))}))
