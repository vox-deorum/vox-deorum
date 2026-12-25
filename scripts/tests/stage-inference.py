"""Build the worker's scorer and stage a synthetic diversity package in a new scratch folder."""

from pathlib import Path
import subprocess
import sys

work = Path(sys.argv[1])
runtime = Path("F:/vox-deorum/vox-deorum-rl/build/vp64-runtime")
build_dir = Path("build/llvm-mingw")
subprocess.run(["C:/Program Files/Git/bin/bash.exe", "simulator/scripts/configure.sh",
                f"-DVOX_RL_ORT_INCLUDE={runtime}/include"], check=True)
subprocess.run(["cmake", "--build", build_dir, "--target", "vox_scorer", "vox_runtime_ctypes",
                "vox_package_io_ctypes", "vox_plan_sets_ctypes", "--parallel", "6"], check=True)

sys.path[:0] = [str(Path.cwd()), str(Path(__file__).resolve().parents[2] / "civ5-dll"), str(runtime)]
import torch
from build_vd import inference_inputs, stage_inference
from learning.clients.export import export
from learning.clients.onnx_inputs import Capacity
from learning.data.examples.loader import TokenStore, model_adapter
from learning.models import build
from learning.models.common.features import fit_stats
from learning.runtime.binding import Runtime
from learning.tests.inference.conftest import published_scene, tiny
from learning.training.checkpoint import save

torch.manual_seed(0)
store = TokenStore(published_scene(), cache=work / "cache")
adapter = model_adapter(Runtime.load().contract["adapter"])
model = build("rotary", dict(tiny, memory=False), fit_stats(store), adapter).eval()
checkpoint = work / "model.pt"
save(checkpoint, model, [], {})
payload = torch.load(checkpoint, map_location="cpu", weights_only=False)
payload["outcome_selection"] = dict(arm="outcome-beam", candidates=8, temperature=1.0,
                                    beamSelection="quality-diversity")
torch.save(payload, checkpoint)
export(checkpoint, work / "policy", [Capacity(128, 512, 4, 64, 128, 32, 8, 32)])
stage_inference(work, inference_inputs(build_dir / "simulator/vox_scorer.dll",
                                       runtime / "onnxruntime/capi", work / "policy"))
