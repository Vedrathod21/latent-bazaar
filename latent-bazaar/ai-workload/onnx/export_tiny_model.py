#!/usr/bin/env python3
"""Export a tiny ONNX model for Latent Bazaar mobile AI workload (v0.4)."""
import os
import numpy as np

try:
    import torch
    import torch.nn as nn
    HAS_TORCH = True
except ImportError:
    HAS_TORCH = False

OUT = os.path.join(os.path.dirname(__file__), "tiny_stem.onnx")

def export_torch():
    class TinyStem(nn.Module):
        def __init__(self):
            super().__init__()
            self.conv = nn.Conv2d(3, 8, kernel_size=3, padding=1, bias=True)
            self.pool = nn.AdaptiveAvgPool2d(1)
        def forward(self, x):
            x = torch.relu(self.conv(x))
            x = self.pool(x)
            return x.view(x.size(0), -1)  # [N, 8]

    model = TinyStem().eval()
    # Fixed weights for determinism across exports
    with torch.no_grad():
        torch.manual_seed(42)
        for p in model.parameters():
            p.copy_(torch.randn_like(p) * 0.1)

    dummy = torch.randn(1, 3, 32, 32)
    torch.onnx.export(
        model, dummy, OUT,
        input_names=["input"], output_names=["features"],
        dynamic_axes={"input": {0: "batch"}, "features": {0: "batch"}},
        opset_version=11,
    )
    print("Exported", OUT)

def export_numpy_onnx():
    """Fallback: minimal ONNX graph via onnx helper if no torch."""
    import onnx
    from onnx import helper, TensorProto, numpy_helper

    # y = ReduceMean(Relu(Conv(x, W) + B)) over spatial -> [1,8]
    W = np.random.RandomState(42).randn(8, 3, 3, 3).astype(np.float32) * 0.1
    B = np.zeros(8, dtype=np.float32)
    W_init = numpy_helper.from_array(W, name="W")
    B_init = numpy_helper.from_array(B, name="B")

    X = helper.make_tensor_value_info("input", TensorProto.FLOAT, [1, 3, 32, 32])
    Y = helper.make_tensor_value_info("features", TensorProto.FLOAT, [1, 8])

    conv = helper.make_node("Conv", ["input", "W", "B"], ["conv_out"], pads=[1,1,1,1])
    relu = helper.make_node("Relu", ["conv_out"], ["relu_out"])
    # Global average pool
    gap = helper.make_node("GlobalAveragePool", ["relu_out"], ["gap_out"])
    squeeze = helper.make_node("Squeeze", ["gap_out"], ["features"], axes=[2, 3])

    graph = helper.make_graph([conv, relu, gap, squeeze], "tiny_stem", [X], [Y], [W_init, B_init])
    model = helper.make_model(graph, opset_imports=[helper.make_opsetid("", 11)])
    model.ir_version = 7
    onnx.checker.check_model(model)
    onnx.save(model, OUT)
    print("Exported (numpy/onnx)", OUT)

if __name__ == "__main__":
    if HAS_TORCH:
        export_torch()
    else:
        try:
            export_numpy_onnx()
        except Exception as e:
            print("Export failed:", e)
            raise
