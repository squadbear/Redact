"""Weight-only block quantization (MatMulNBits, optionally GatherBlockQuantized for the 256k x 768 embedding).

usage: python -I quant_nbits.py <src.onnx> <dst.onnx> [--bits 4] [--block 32] [--gather] [--asym]
  model.onnx      -> model_q4.onnx      (fp32 activations, 4-bit weights)   dtype 'q4'
  model_fp16.onnx -> model_q4f16.onnx   (fp16 activations, 4-bit weights)   dtype 'q4f16'
"""
import argparse, time
import onnx
from onnxruntime.quantization.matmul_nbits_quantizer import MatMulNBitsQuantizer, DefaultWeightOnlyQuantConfig

ap = argparse.ArgumentParser()
ap.add_argument("src"); ap.add_argument("dst")
ap.add_argument("--bits", type=int, default=4); ap.add_argument("--block", type=int, default=32)
ap.add_argument("--gather", action="store_true"); ap.add_argument("--asym", action="store_true")
a = ap.parse_args()
t0 = time.time()
m = onnx.load(a.src)
ops = ("MatMul", "Gather") if a.gather else ("MatMul",)
cfg = DefaultWeightOnlyQuantConfig(block_size=a.block, is_symmetric=not a.asym, bits=a.bits, op_types_to_quantize=ops,
                                   quant_axes=(("MatMul", 0), ("Gather", 1)))
q = MatMulNBitsQuantizer(m, bits=a.bits, block_size=a.block, is_symmetric=not a.asym, op_types_to_quantize=ops,
                         quant_axes=(("MatMul", 0), ("Gather", 1)), algo_config=cfg)
q.process()
onnx.save(q.model.model, a.dst)
from collections import Counter
print(Counter(n.op_type for n in q.model.model.graph.node if n.op_type in ("MatMulNBits", "GatherBlockQuantized", "MatMul", "Gather")))
print(f"saved {a.dst} in {time.time()-t0:.1f}s", flush=True)
