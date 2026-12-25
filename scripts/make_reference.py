"""Generate tests/unit/reference.json with SciPy and python-control.

These libraries share no code with src/engine, so agreement is real evidence.
Usage: pip install scipy control && python scripts/make_reference.py
"""
import json
import pathlib

import control as ct
import numpy as np
from scipy.linalg import solve_continuous_are
from scipy.optimize import brentq, minimize_scalar
from scipy.signal import place_poles

PLANTS = {
    "lag3": ([1], [1, 3, 3, 1], 0),
    "motor": ([10], [1, 11, 10, 0], 0),
    "spring": ([1], [1, 0.4, 1], 0),
    "unstable": ([10], np.polymul(np.polymul([1, -1], [1, 5]), [1, 20]).tolist(), 0),
    "nonmin": ([-1, 1], [1, 3, 3, 1], 0),
    "thermal": ([2], [10, 1], 2),
}
PIDS = {
    "lag3": (3, 1, 2),
    "motor": (4, 0.5, 1),
    "spring": (2, 1, 3),
    "unstable": (30, 10, 8),
    "nonmin": (0.6, 0.3, 0.4),
    "thermal": (1.2, 0.15, 1),
}
N = 10


def pid_tf(kp, ki, kd):
    tf = kd / (kp * N)
    return ct.tf([kp], [1]) + ct.tf([ki], [1, 0]) + ct.tf([kd, 0], [tf, 1])


loops = {}
for name, (num, den, delay) in PLANTS.items():
    c, g = pid_tf(*PIDS[name]), ct.tf(num, den)
    loop = c * g
    f = lambda w: complex(loop(1j * w)) * np.exp(-1j * w * delay)
    w = np.logspace(-4, 4, 200001)
    resp = np.asarray(loop(1j * w)).ravel() * np.exp(-1j * w * delay)
    k = int(np.argmax(1 / abs(1 + resp)))
    peak = minimize_scalar(lambda x: -1 / abs(1 + f(x)), bounds=(w[k - 1], w[k + 1]), method="bounded",
                           options={"xatol": 1e-12})
    pcs = [brentq(lambda x: f(x).imag, w[i], w[i + 1]) for i in range(len(w) - 1)
           if resp[i].imag * resp[i + 1].imag < 0 and resp[i].real < 0]
    gms = [1 / abs(f(x)) for x in pcs]
    gcs = [brentq(lambda x: abs(f(x)) - 1, w[i], w[i + 1]) for i in range(len(w) - 1)
           if (abs(resp[i]) - 1) * (abs(resp[i + 1]) - 1) < 0]
    pms = [(180 + np.degrees(np.angle(f(x))) + 180) % 360 - 180 for x in gcs]
    entry = {
        "num": num, "den": den, "delay": delay, "pid": PIDS[name],
        "ms": -peak.fun,
        "gm": min(gms, key=lambda v: abs(np.log(v))) if gms else None,
        "pm": min(pms, key=abs) if pms else None,
    }
    if delay == 0:
        cl = ct.feedback(loop, 1)
        t = np.linspace(0, 12, 4801)
        y = ct.step_response(cl, t).outputs
        # Load step at the plant input.
        d = ct.step_response(ct.feedback(g, c), t).outputs
        entry |= {"t": t[::400].tolist(), "y": y[::400].tolist(), "d": d[::400].tolist()}
        entry["poles"] = sorted([[p.real, p.imag] for p in ct.poles(ct.minreal(cl, verbose=False))])
    loops[name] = entry

# First-order plant with dead time under proportional control, solved exactly by
# the method of steps: T y' = -y + K Kp (1 - y(t - L)).
T_, K_, L_, KP = 10.0, 2.0, 2.0, 2.0
h = 1e-4
m = round(L_ / h)
ys = np.zeros(round(20 / h) + 1)
e = np.exp(-h / T_)
for i in range(len(ys) - 1):
    j = i - m
    if j < 0:
        continue
    v = K_ * KP * (1 - (ys[j] + ys[j + 1]) / 2)
    ys[i + 1] = e * ys[i] + (1 - e) * v
delay_p = {"T": T_, "K": K_, "L": L_, "kp": KP,
           "t": [2.0 * i for i in range(11)], "y": [float(ys[round(2.0 * i / h)]) for i in range(11)]}

# Cart and inverted pendulum.
M, mp, l, grav = 0.5, 0.2, 0.3, 9.8
A = np.array([[0, 1, 0, 0], [0, 0, -mp * grav / M, 0], [0, 0, 0, 1], [0, 0, (M + mp) * grav / (M * l), 0]])
B = np.array([[0], [1 / M], [0], [-1 / (M * l)]])
C = np.array([[1.0, 0, 0, 0]])
P = solve_continuous_are(A, B, 5 * C.T @ C, np.array([[0.2]]))
poles = [-2 + 1j, -2 - 1j, -8, -9]
num, den = ct.ss2tf(ct.ss(A, B, C, 0)).num[0][0], ct.ss2tf(ct.ss(A, B, C, 0)).den[0][0]
pend = {"A": A.tolist(), "B": B.tolist(), "C": C.tolist(),
        "lqr": (np.linalg.solve([[0.2]], B.T @ P)).tolist(),
        "poles": [[complex(p).real, complex(p).imag] for p in poles],
        "place": place_poles(A, B, poles).gain_matrix.tolist(),
        "num": np.trim_zeros(np.where(abs(num) < 1e-9, 0, num), "f").tolist(), "den": den.tolist()}
K = place_poles(A, B, poles).gain_matrix
Nr = float(-1 / (C @ np.linalg.solve(A - B @ K, B))[0, 0])
t = np.linspace(0, 6, 601)
pend["Nr"] = Nr
pend["t"] = t[::50].tolist()
pend["y"] = ct.step_response(ct.ss(A - B @ K, B * Nr, C, 0), t).outputs[::50].tolist()

out = pathlib.Path(__file__).parent.parent / "tests/unit/reference.json"
out.write_text(json.dumps({"loops": loops, "delayP": delay_p, "pendulum": pend}, indent=1) + "\n")
print("wrote", out)
