"""Convert the FP32 ONNX export of bardsai/eu-pii-anonimization-multilang-v3 to FP16 for WebGPU.

- keep_io_types=True: inputs stay int64, the `logits` output stays float32 (decoder code is unchanged).
- The rotary-embedding subgraph (/model/rotary_emb/*) stays FP32: angles pos*inv_freq lose ~1 rad of precision at
  position 2048 in fp16 (ulp(2048)=2), which would corrupt RoPE. Cos/Sin outputs are cast to fp16 afterwards.
- Out-of-range constants (the -3.4e38 attention-mask fill) are clamped to -1e4 by the converter (safe for softmax).

usage: python -I convert_fp16.py <model.onnx> <model_fp16.onnx>
"""
import sys, time
import onnx
from onnxconverter_common import float16

src, dst = sys.argv[1], sys.argv[2]
t0 = time.time()
m = onnx.load(src)
block_nodes = [n.name for n in m.graph.node if "rotary_emb" in n.name]
print(f"loaded in {time.time()-t0:.1f}s; keeping {len(block_nodes)} rotary nodes in fp32", flush=True)
m16 = float16.convert_float_to_float16(m, keep_io_types=True, node_block_list=block_nodes, disable_shape_infer=False)
# The export contains no-op fp32->fp32 Casts (e.g. around the attention Softmax). The converter retypes their
# outputs to fp16 in value_info but leaves `to=FLOAT`, which ORT rejects ("Type (tensor(float16)) of output arg
# ... does not match expected type (tensor(float))"). Make them fp16->fp16 no-ops (ORT folds them away).
vi = {v.name: v.type.tensor_type.elem_type for v in m16.graph.value_info}
fixed = 0
for n in m16.graph.node:
    if n.op_type != "Cast" or n.name in block_nodes:
        continue
    to = next(a for a in n.attribute if a.name == "to")
    if to.i == onnx.TensorProto.FLOAT and vi.get(n.output[0]) == onnx.TensorProto.FLOAT16:
        to.i = onnx.TensorProto.FLOAT16
        fixed += 1
print(f"retyped {fixed} no-op Cast nodes to fp16", flush=True)
onnx.save(m16, dst)
print(f"saved {dst} in {time.time()-t0:.1f}s", flush=True)
