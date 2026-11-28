"""Pack an unsigned INT8 GigaAM graph with deterministic blockwise four-bit weights."""
import json
from pathlib import Path

import numpy as np
import onnx
from onnx import numpy_helper


def pack_weights(source: Path, directory: Path):
    model = onnx.load(source)
    block_size = 64
    records = []
    offset = 0
    with (directory / "weights.q4").open("wb") as packed:
        for tensor in model.graph.initializer:
            if tensor.data_type != onnx.TensorProto.UINT8 or len(tensor.raw_data) < 4096:
                continue
            values = numpy_helper.to_array(tensor).ravel()
            count = len(values)
            padded = np.pad(values, (0, -count % block_size), mode="edge")
            blocks = padded.reshape(-1, block_size).astype(np.int16)
            low = blocks.min(axis=1, keepdims=True)
            span = blocks.max(axis=1, keepdims=True) - low
            denominator = np.maximum(span, 1)
            codes = (15 * (blocks - low) + denominator // 2) // denominator
            start = packed.tell()
            low.astype("uint8").tofile(packed)
            span.astype("uint8").tofile(packed)
            (codes[:, ::2] + 16 * codes[:, 1::2]).astype("uint8").tofile(packed)
            records.append({"name": tensor.name, "start": start, "count": count})
            onnx.external_data_helper.set_external_data(
                tensor, location="giga-weights.bin", offset=offset, length=count)
            tensor.ClearField("raw_data")
            offset += count
    onnx.save_model(model, directory / "model.onnx")
    (directory / "weights.json").write_text(json.dumps(
        {"block": block_size, "bytes": offset, "records": records}, separators=(",", ":")), encoding="utf-8")
