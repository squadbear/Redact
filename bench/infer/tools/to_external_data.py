"""Re-save an ONNX model with its weights in an external `.onnx_data` file (graph stays in the `.onnx`).

With external data, onnxruntime-web uploads initializers that live on the GPU straight from the JS ArrayBuffer to
the device (ORT's mountExternalData loader, mode 1) instead of copying the whole model through the WASM heap.

usage: python -I to_external_data.py <src.onnx> <dst.onnx>       # writes <dst.onnx> and <dst.onnx>_data
transformers.js: from_pretrained(id, { model_file_name: "model_ext", dtype: "fp16", use_external_data_format: true })
"""
import os, sys, onnx

src, dst = sys.argv[1], sys.argv[2]
m = onnx.load(src)
loc = os.path.basename(dst) + "_data"
if os.path.exists(os.path.join(os.path.dirname(dst), loc)):
    os.remove(os.path.join(os.path.dirname(dst), loc))
onnx.save_model(m, dst, save_as_external_data=True, all_tensors_to_one_file=True, location=loc, size_threshold=1024)
print(dst, os.path.getsize(dst), loc, os.path.getsize(os.path.join(os.path.dirname(dst), loc)))
