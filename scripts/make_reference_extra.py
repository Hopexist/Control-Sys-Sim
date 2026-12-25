"""Generate tests/unit/reference-extra.json: checks for features added after the first release.

Usage: pip install scipy control && python scripts/make_reference_extra.py
"""
import json
import pathlib

import control as ct
import numpy as np
from scipy import signal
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

# Measurement noise held for h seconds. Trajectories by exact discretization; RMS by integrating the spectrum.
out["noise"] = {}
h = 0.05
values = np.random.default_rng(4).normal(size=200)
for name, r in loops.items():
    c, g = controller(*r["pid"]), ct.tf(r["num"], r["den"])
    L = r["delay"]
    w = np.linspace(1e-4, 2 * np.pi / h * 60, 1200001)
    lag = np.exp(-1j * w * L)
    cs = -c(1j * w) / (1 + c(1j * w) * g(1j * w) * lag)
    phi = h * np.sinc(w * h / 2 / np.pi) ** 2
    out["noise"][name] = {"rms": float(np.sqrt(np.trapezoid(abs(cs) ** 2 * phi, w) / np.pi))}
    if L == 0:
        tu, ty = ct.minreal(-c / (1 + c * g), verbose=False), ct.minreal(-c * g / (1 + c * g), verbose=False)
        sim = lambda s: signal.dlsim(
            signal.cont2discrete((s.num[0][0], s.den[0][0]), h, "zoh"), values)[1][:, 0].tolist()
        out["noise"][name] |= {"u": sim(tu), "y": sim(ty)}
out["noise_input"] = {"h": h, "values": values.tolist()}

# Step responses with a lead-lag compensator k(s+z)/(s+p).
out["leadlag"] = []
for num, den, k, z, p in [([1], [1, 0, 0], 40, 1, 10), ([1], [1, 3, 3, 1], 20, 1.5, 10), ([10], [1, 11, 10, 0], 1, 0.1, 0.01), ([2, 3], [1, 4, 5, 6], 3, 2, 2)]:
    loop = k * ct.tf([1, z], [1, p]) * ct.tf(num, den)
    t = np.linspace(0, 8, 9)
    y = ct.forced_response(ct.tf2ss(ct.feedback(loop, 1)), T=np.linspace(0, 8, 8001), inputs=1)
    w = np.logspace(-4, 4, 400001)
    ph = np.degrees(np.angle((1j * w + z) / (1j * w + p)))
    i = np.argmax(abs(ph))
    out["leadlag"].append({"num": num, "den": den, "k": k, "z": z, "p": p, "t": t.tolist(), "y": y.outputs[::1000].tolist(),
                           "poles": [[v.real, v.imag] for v in ct.feedback(loop, 1).poles()], "peak": [float(ph[i]), float(w[i])]})

# Sampled PID with backward differences and a held control, fractional dead time included.
def sampled(num, den, delay, pid, h, steps=None):
    kp, ki, kd = pid
    a, b, c, _ = signal.tf2ss(num, den)
    n = len(a)
    d = int(np.floor(delay / h + 1e-9))
    r = max(0.0, delay - d * h)
    step = lambda dt: signal.cont2discrete((a, b, c, np.zeros((1, 1))), dt)[:2] if dt > 1e-12 else (np.eye(n), np.zeros((n, 1)))
    (p1, g1), (p2, g2) = step(r), step(h - r)
    phi, old, new = p2 @ p1, p2 @ g1, g2
    tau = abs(kd) / (kp * N)
    # State: plant, past controls u[k-1]..u[k-d-1], integral, filtered derivative, last error.
    m = n + d + 1 + 3
    I, D, E = m - 3, m - 2, m - 1
    M, R = np.zeros((m, m)), np.zeros(m)
    q = kd / (tau + h) if kd else 0
    er = np.zeros(m); er[:n] = -c[0]
    M[I] = ki * h * er; M[I, I] += 1; R[I] = ki * h
    M[D] = q * er; M[D, D] += tau / (tau + h) if kd else 0; M[D, E] -= q; R[D] = q
    M[E] = er; R[E] = 1
    u, ru = kp * er + M[I] + M[D], kp + R[I] + R[D]
    M[:n, :n] += phi
    uk = lambda j: (u, ru) if j == 0 else (np.eye(m)[n + j - 1], 0)
    for gain, j in ((new, d), (old, d + 1)):
        row, ref = uk(j)
        M[:n] += gain @ row[None, :]; R[:n] += gain[:, 0] * ref
    M[n], R[n] = u, ru
    for j in range(1, d + 1):
        M[n + j, n + j - 1] = 1
    radius = max(abs(np.linalg.eigvals(M)))
    if steps is None:
        return radius
    x, ys, us = np.zeros(m), [], []
    for _ in range(steps):
        ys.append(float(c[0] @ x[:n])); us.append(float(u @ x + ru)); x = M @ x + R
    return radius, ys, us


out["sampled"] = {}
for name, r in loops.items():
    f = lambda h: sampled(r["num"], r["den"], r["delay"], r["pid"], h)
    grid = np.geomspace(1e-3, 20, 4000) if r["delay"] == 0 else np.geomspace(0.02, 20, 1500)
    first = next(i for i, h in enumerate(grid) if f(h) > 1)
    runs = []
    for h in (0.05, 0.13, 0.4):
        radius, y, u = sampled(r["num"], r["den"], r["delay"], r["pid"], h, 60)
        runs.append({"h": h, "radius": float(radius), "y": y, "u": u})
    out["sampled"][name] = {"longest": float(brentq(lambda h: f(h) - 1, grid[first - 1], grid[first], xtol=1e-10)), "runs": runs}

(here / "reference-extra.json").write_text(json.dumps(out, indent=1) + "\n")
print("wrote", list(out))
