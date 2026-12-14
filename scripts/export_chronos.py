"""Export amazon/chronos-bolt-small to ONNX for the browser, quantise to int8, and check both
against the original PyTorch model on real series.

Usage: python export_chronos.py <local model dir> <output dir> <folder with PRSA_Data_*.csv for checks>
"""
import glob, json, os, sys, time
import numpy as np, pandas as pd, torch
from chronos import BaseChronosPipeline

src, out, data_dir = sys.argv[1:4]
os.makedirs(out, exist_ok=True)
CTX = 512
import chronos.chronos_bolt as cb
def _nanmean(x, dim=-1):                       # nanmean written with export-friendly ops (identical maths)
    m = ~torch.isnan(x); x0 = torch.where(m, x, torch.zeros_like(x))
    n = m.to(x.dtype).sum(dim=dim, keepdim=True)
    return torch.where(n > 0, x0.sum(dim=dim, keepdim=True) / n.clamp(min=1), torch.full_like(n, float("nan")))
def _norm_forward(self, x, loc_scale=None):
    orig = x.dtype; x = x.to(torch.float32)
    if loc_scale is None:
        loc = torch.nan_to_num(_nanmean(x), nan=0.0)
        scale = torch.nan_to_num(_nanmean((x - loc).square()).sqrt(), nan=1.0)
        scale = torch.where(scale == 0, torch.full_like(scale, self.eps), scale)
    else:
        loc, scale = loc_scale
    y = (x - loc) / scale
    if self.use_arcsinh: y = torch.arcsinh(y)
    return y.to(orig), (loc, scale)
_orig_forward = cb.InstanceNorm.forward
def _decode(self, input_embeds, attention_mask, hidden_states, output_attentions=False):   # same as library, with an explicit int64 start token
    ids = (attention_mask[:, :1] * 0).to(torch.long) + int(self.config.decoder_start_token_id)
    return self.decoder(input_ids=ids, encoder_hidden_states=hidden_states, encoder_attention_mask=attention_mask,
                        output_attentions=output_attentions, return_dict=True).last_hidden_state
cb.ChronosBoltModelForForecasting.decode = _decode
# The encoder's register token and the decoder start token are built with torch.full(size, <int>) and no dtype.
# Eager PyTorch makes them int64, but the tracer writes a float ConstantOfShape, which ONNX rejects as a Gather index.
# Give integer fills an explicit int64 dtype (same values; float fills such as NaN padding are untouched).
_torch_full = torch.full
def _full(size, fill_value, *args, **kw):
    if "dtype" not in kw and isinstance(fill_value, int) and not isinstance(fill_value, bool): kw["dtype"] = torch.long
    return _torch_full(size, fill_value, *args, **kw)
torch.full = _full
pipe = BaseChronosPipeline.from_pretrained(src, device_map="cpu", torch_dtype=torch.float32)
model = pipe.model.eval()

class Wrap(torch.nn.Module):
    def __init__(self, m): super().__init__(); self.m = m
    def forward(self, context):                     # (batch, CTX) float32, NaN = missing / left padding
        return self.m(context=context).quantile_preds  # (batch, 9, 64)

w = Wrap(model).eval()
# reference output with the ORIGINAL code, before patching, to prove the rewrite is identical
_chk = torch.randn(3, CTX); _chk[:, :50] = float("nan")
with torch.no_grad(): _ref = w(_chk)
cb.InstanceNorm.forward = _norm_forward
with torch.no_grad(): _new = w(_chk)
print("max difference, patched vs original model:", float((_ref - _new).abs().max()))
dummy = torch.randn(2, CTX); dummy[:, :100] = float("nan")
fp32 = os.path.join(out, "chronos-bolt-small.fp32.onnx")
with torch.no_grad():
    batch = torch.export.Dim("batch", min=1, max=64)
    prog = torch.onnx.export(w, (dummy,), input_names=["context"], output_names=["quantiles"],
                             dynamic_shapes={"context": {0: batch}}, opset_version=18, dynamo=True, external_data=False)
    prog.optimize(); prog.save(fp32, external_data=False)
from onnxruntime.quantization import quantize_dynamic, QuantType
int8 = os.path.join(out, "chronos-bolt-small.int8.onnx")
from onnxruntime.quantization.shape_inference import quant_pre_process
import onnx
prep = os.path.join(out, "chronos-bolt-small.prep.onnx")
quant_pre_process(fp32, prep, skip_symbolic_shape=True)
quantize_dynamic(prep, int8, weight_type=QuantType.QInt8, extra_options={"DefaultTensorType": onnx.TensorProto.FLOAT})
print({os.path.basename(p): round(os.path.getsize(p) / 1e6, 1) for p in (fp32, int8)}, "MB")

# ---------------------------------------------------------------- check against PyTorch on real hourly PM2.5 and temperature series
import onnxruntime as ort
s32, s8 = ort.InferenceSession(fp32), ort.InferenceSession(int8)
files = sorted(glob.glob(os.path.join(data_dir, "PRSA_Data_*.csv")))
rng = np.random.default_rng(0); res = []
for f in files:
    d = pd.read_csv(f)
    for col in ["PM2.5", "TEMP"]:
        x = d[col].values.astype("float32")
        for _ in range(3):
            end = int(rng.integers(CTX + 100, len(x) - 64))
            ctx, fut = x[end - CTX:end], x[end:end + 64]
            if np.isnan(fut).any(): continue
            cb.InstanceNorm.forward = _orig_forward
            with torch.no_grad(): ref = w(torch.tensor(ctx)[None]).numpy()[0]
            cb.InstanceNorm.forward = _norm_forward
            q32 = s32.run(None, {"context": ctx[None]})[0][0]; q8 = s8.run(None, {"context": ctx[None]})[0][0]
            res.append({"series": col, "mae_true_torch": float(np.abs(ref[4] - fut).mean()), "mae_true_int8": float(np.abs(q8[4] - fut).mean()),
                        "max_diff_fp32_vs_torch": float(np.nanmax(np.abs(q32 - ref))), "rel_diff_int8_vs_torch": float(np.abs(q8 - ref).mean() / (np.abs(ref).mean() + 1e-9))})
r = pd.DataFrame(res)
pd.set_option("display.width", 200); print(r.groupby("series")[["mae_true_torch", "mae_true_int8", "max_diff_fp32_vs_torch", "rel_diff_int8_vs_torch"]].mean().round(4).to_string()); print("checks:", len(r))
t = time.time(); [s8.run(None, {"context": np.random.randn(1, CTX).astype("float32")}) for _ in range(20)]; print("int8 cpu ms/forecast", round((time.time() - t) / 20 * 1000, 1))
json.dump({"context_length": CTX, "prediction_length": 64, "quantiles": [0.1, 0.2, 0.3, 0.4, 0.5, 0.6, 0.7, 0.8, 0.9], "source": "amazon/chronos-bolt-small (Apache-2.0)"},
          open(os.path.join(out, "chronos-bolt-small.json"), "w"), indent=1)
