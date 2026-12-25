"""Generate tests/unit/reference-extra.json: checks for features added after the first release.

Usage: pip install scipy control && python scripts/make_reference_extra.py
"""
import json
import pathlib

import control as ct
import numpy as np
from scipy import signal
from scipy.optimize import brentq, curve_fit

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
    M[I] = ki * h * er; M[I, I] += 1 if ki else 0; R[I] = ki * h  # an unused integrator would add a pole at 1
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

# Badly scaled loops with integrators: spectral radius at several sample times.
out["sampled_odd"] = []
for num, den, delay, pid in [
    ([3.636e-14, 3.466e-17], [1, 0.01134, 0.00002677, 8.615e-9, 0, 0], 1000.0, (3.37, 0.000875, 83900)),
    ([1e6], [1, 1000, 0], 0.0, (0.5, 5, 0.0004)),
    ([2e-5], [1, 0.01, 0], 40.0, (0.5, 0.0002, 60)),
    ([1], [1, 0, 0], 0.3, (0.5, 0.02, 1)),
]:
    unit = (delay or 1 / den[1])
    out["sampled_odd"].append({"num": num, "den": den, "delay": delay, "pid": pid,
                               "runs": [[unit * k, float(sampled(num, den, delay, pid, unit * k))] for k in (0.05, 0.2, 0.5, 1.0, 1.5062, 3.0, 8.0)]})

# Random loops: stable or not, by eigenvalues. The listed ones once went wrong.
odd = [([34.53, 5822, 245300], [1, -72.03, -2716, -169.6, -3929], 0.0, (19.3, 4.03, 0), 0.11476321560532),
       ([8.013, 21.65, 5.846], [1, 3.741, 79.71, 286.6, 257.2, 79.8], 5.0, (0.0634, 0.171, 0.0247), 0.0709822948191013),
       # Resonances so sharp that a frequency grid steps over them.
       ([-0.00001146], [1, 0.02707, 0.7404, 0.02004], 50.0, (-12.9, -7.02, -627), 46.27173940170286),
       ([1581e6, 1545e10, 5412e12], [1, 6416, 4572e4, 2302e8, 3529e11, 0], 0.0, (0.354, 0, 0), 0.0002727270854000396),
       ([41.76, 13.21], [1, 4.982, 18.17, 58.85, 75.91, 9.115], 1.0, (0.0191, 0, 0.00293), 10.070021675868556)]
pick = np.random.default_rng(5)
while len(odd) < 160:
    n = int(pick.integers(1, 6))
    poles = []
    while len(poles) < n:
        k, m = pick.random(), 10 ** pick.uniform(-1, 1)
        if k < 0.4 and len(poles) + 2 <= n:
            z = pick.choice([0.05, 0.3, 0.9])
            poles += [m * (-z + 1j * np.sqrt(1 - z * z)), m * (-z - 1j * np.sqrt(1 - z * z))]
        else:
            poles.append(0 if k < 0.5 else m if k < 0.6 else -m)
    den = np.real(np.poly(poles))
    pid = (10 ** pick.uniform(-1.5, 0.5), 10 ** pick.uniform(-2, 0), pick.choice([0, 0.1, 1]))
    odd.append(([10 ** pick.uniform(-1, 0.5) * abs(den[-1] or 1)], den.tolist(), float(pick.choice([0, 0.1, 1, 5])), pid, 10 ** pick.uniform(-1.3, 0.3)))
out["sampled_random"] = []
for num, den, delay, pid, h in odd:
    radius = sampled(num, den, delay, pid, h)
    if abs(radius - 1) > 1e-4:
        out["sampled_random"].append({"num": num, "den": den, "delay": delay, "pid": [float(v) for v in pid], "h": h, "stable": bool(radius < 1)})

# Fit of a first-order model with dead time to recorded steps, by SciPy's curve_fit from many starts.
def fopdt(t, k, tau, delay, base):
    s = np.maximum(t - delay, 0)
    return base + k * (1 - np.exp(-s / tau))


rng = np.random.default_rng(7)
out["fit"] = []
even = np.arange(0, 60.5, 1.0)
for name, t, at, du, noise, y in [
    ("noisy heater", even, 5, 10, 0.2, lambda t: 20 + 10 * fopdt(t, 2, 10, 2, 0)),
    ("falls", even, 0, -4, 0.1, lambda t: 5 - 4 * fopdt(t, 1.5, 8, 3.3, 0)),
    ("uneven times", np.sort(rng.uniform(0, 40, 80)), 3.7, 2, 0.05, lambda t: 1 + 2 * fopdt(t, 0.8, 4, 1.6, 0)),
    ("two lags", even, 0, 1, 0.01, lambda t: np.where(t > 0, 1 - (9 * np.exp(-t / 9) - 4 * np.exp(-t / 4)) / 5, 0)),
    ("stops early", np.arange(0, 12, 0.25), 1, 1, 0.01, lambda t: fopdt(t, 3, 10, 2, 0)),
]:
    data = np.round(y(t - at) + noise * rng.standard_normal(len(t)), 5)
    best = None
    span = t[-1] - at
    for tau0 in np.geomspace(span / 50, span * 3, 8):
        for d0 in np.linspace(0.01, 0.4, 14) * span:
            try:
                p, cov = curve_fit(fopdt, t - at, data, [np.ptp(data) * np.sign(du), tau0, d0, data[0]], maxfev=4000, ftol=1e-13, xtol=1e-13)
            except RuntimeError:
                continue
            sse = float(np.sum((fopdt(t - at, *p) - data) ** 2))
            if p[1] > 0 and p[2] > 0 and (best is None or sse < best[0]):
                best = (sse, p, np.sqrt(np.diag(cov)))
    sse, p, sd = best
    out["fit"].append({"name": name, "t": t.tolist(), "y": data.tolist(), "at": at, "du": du, "sse": sse,
                       "params": [p[0] / du, p[1], p[2], p[3]], "se": [sd[0] / abs(du), sd[1], sd[2], sd[3]]})

(here / "reference-extra.json").write_text(json.dumps(out, indent=1) + "\n")
print("wrote", list(out))
