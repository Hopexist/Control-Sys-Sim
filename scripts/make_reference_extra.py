"""Generate tests/unit/reference-extra.json: checks for features added after the first release.

Usage: pip install scipy control && python scripts/make_reference_extra.py
"""
import json
import pathlib

import control as ct
import numpy as np
from scipy.optimize import brentq

here = pathlib.Path(__file__).parent.parent / "tests/unit"
loops = json.loads((here / "reference.json").read_text())["loops"]
N = 10
out = {}


def controller(kp, ki, kd):
    return ct.tf([kp], [1]) + ct.tf([ki], [1, 0]) + ct.tf([kd, 0], [kd / (kp * N), 1])


# Frequency response of each loop, dead time included exactly.
out["bode"] = {}
for name, r in loops.items():
    loop = controller(*r["pid"]) * ct.tf(r["num"], r["den"])
    f = lambda w: complex(loop(1j * w)) * np.exp(-1j * w * r["delay"])
    w = np.logspace(-2, 2, 9)
    # Closed-loop bandwidth: last crossing of -3 dB, found on a dense grid.
    g = np.logspace(-4, 4, 100001)
    t = lambda x: abs(f(x) / (1 + f(x))) - np.sqrt(0.5)
    v = np.array([t(x) for x in g[::20]])
    k = [i for i in range(len(v) - 1) if v[i] > 0 >= v[i + 1]]
    out["bode"][name] = {
        "w": w.tolist(),
        "db": [20 * np.log10(abs(f(x))) for x in w],
        "phase": [float(np.degrees(np.angle(f(x)))) for x in w],
        "bandwidth": brentq(t, g[::20][k[-1]], g[::20][k[-1] + 1]),
    }

(here / "reference-extra.json").write_text(json.dumps(out, indent=1) + "\n")
print("wrote", list(out))
