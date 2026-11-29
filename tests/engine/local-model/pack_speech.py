"""Store large T-one weight matrices in int8 with per-row scales in the ONNX graph."""
import numpy as np
import onnx
from onnx import TensorProto, helper, numpy_helper


def pack_weights(source, destination):
    model = onnx.load(source)
    initializers = []
    unpack_nodes = []
    for tensor in model.graph.initializer:
        if tensor.data_type != TensorProto.FLOAT16 or len(tensor.dims) < 2 or np.prod(tensor.dims) < 4096:
            initializers.append(tensor)
            continue
        name = tensor.name
        values = numpy_helper.to_array(tensor).astype(np.float32)
        row_axes = tuple(range(1, values.ndim))
        scale = np.max(np.abs(values), axis=row_axes, keepdims=True) / 127
        scale = np.maximum(scale, 2 ** -20).astype(np.float16)
        packed = np.clip(np.round(values / scale), -127, 127).astype(np.int8)
        initializers.extend([numpy_helper.from_array(packed, name + "_packed8"),
                             numpy_helper.from_array(scale.astype(np.float32), name + "_stride")])
        unpack_nodes.extend([
            helper.make_node("Cast", [name + "_packed8"], [name + "_f32"], to=TensorProto.FLOAT),
            helper.make_node("Mul", [name + "_f32", name + "_stride"], [name + "_restored"]),
            helper.make_node("Cast", [name + "_restored"], [name], to=TensorProto.FLOAT16),
        ])
    del model.graph.initializer[:]
    model.graph.initializer.extend(initializers)
    original_nodes = list(model.graph.node)
    del model.graph.node[:]
    model.graph.node.extend(unpack_nodes + original_nodes)
    onnx.checker.check_model(model)
    onnx.save(model, destination)
