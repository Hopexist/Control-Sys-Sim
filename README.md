# Control Systems Simulator

Design a feedback loop in the browser and see its step response as you change it.

**Use it at https://hopexist.github.io/Control-Sys-Sim/**. It runs in the browser on a computer or a phone, and there is nothing to install.

| Tool | What it does |
|---|---|
| **PID** | Tune gains with sliders. Shows the output, the control signal, stability margins, load disturbances, actuator limits, anti-windup, measurement noise, and a controller that samples at intervals. |
| **State space** | Place poles or solve LQR for a transfer function, an inverted pendulum or your own matrices, with an optional state estimator. |
| **Root locus** | Drag a closed-loop pole to set the gain, and the pole and zero of a lead–lag compensator. Lists asymptotes, breakaway points and axis crossings. |
| **Frequency** | Bode and Nyquist plots with the margins marked, bandwidth, delay margin and a Nyquist count of unstable poles. |
| **Compare tuning** | Runs Ziegler–Nichols, a second rule (SIMC, Cohen–Coon or Tyreus–Luyben), numerical optimization and your own gains on the same test, and scores them. Then repeats the test on plants that differ from the model. |
| **Fit data** | Fits a first-order model with dead time to a recorded step, pasted as CSV, with uncertainty ranges. The model can then be the plant in the other tools. |

After a change, the PID and state-space tools keep the earlier response as a dashed line, run on the same test, so you can see what the change did. **Explain these figures** shows what each result means, and **Guide** opens a worked example for the current tool.

Enter a plant as an expression such as `(s+1)^3` or as coefficients such as `1 3 3 1`, with optional dead time. The address bar holds the design, so a link shares it. A recording pasted into **Fit data** stays in your browser and is not part of the link.

## Run it

Needs Node 22.12 or later.

```
npm install
npm run dev
```

`npm run build` writes a static site to `dist/` that works from any web host.

To update the live site, merge to `main`, then run the **Deploy to Pages** workflow from the Actions tab. It doesn't run by itself. In a fork, first set Pages → Source to **GitHub Actions** in the repository settings.

## How the comparison works

Every method controls the same plant through the same sequence: a unit setpoint step, then a load disturbance. The optimizer searches the logarithms of the gains with a coarse scan and Nelder–Mead. It minimizes ITAE, IAE or ISE, within a limit on the sensitivity peak (robustness) and on the control signal.

The optimizer is judged on the criterion it minimizes, so read the other rows too. With tight limits, Ziegler–Nichols sometimes scores better by being less robust, and the summary says so. Some plants have no Ziegler–Nichols answer, and the tool explains why.

## Accuracy

The numerics are written for this project and tested against SciPy, python-control and closed-form solutions. Simulation treats dead time exactly. Root locus, state space and closed-loop poles use a Padé approximation of it.

Limits: single input and single output, plant order up to 8, continuous-time controllers except in the PID tool. This is a design and teaching aid. Verify a tuning on your own system before you rely on it.

## Tests

```
npm run check                  # unit tests, types, build
npx playwright install chromium   # once
npm run e2e                    # browser tests
```
