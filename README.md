# Control Systems Simulator

Design a feedback loop in the browser and see its step response as you change it.

**Use it at https://hopexist.github.io/Control-Sys-Sim/**. It runs in the browser on a computer or a phone, and there is nothing to install.

<picture>
  <source media="(prefers-color-scheme: dark)" srcset="docs/images/pid-dark.png">
  <img src="docs/images/pid-light.png" alt="The PID tool. A block diagram of the loop sits above a step response, with the response from before the last change as a dashed line. The gains are set with sliders on the right.">
</picture>

## Tools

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

## Screenshots

| Compare tuning | State space |
|---|---|
| ![Four tuning methods on the same test, each in its own colour](docs/images/compare.png) | ![Step response of an inverted pendulum under LQR, with its matrices](docs/images/state-space.png) |
| **Root locus** | **Frequency** |
| ![Root locus with closed-loop poles that can be dragged](docs/images/root-locus.png) | ![Bode plot with the gain and phase margins marked](docs/images/frequency.png) |

**Fit data** turns a recorded step into a model:

![A recorded step and the model fitted to it, with the differences below](docs/images/fit-data.png)

It also works on a phone, in a light or dark theme:

<p>
  <img src="docs/images/phone-pid.png" width="260" alt="The PID tool on a phone, light theme">
  <img src="docs/images/phone-compare.png" width="260" alt="Compare tuning on a phone, dark theme">
</p>

## Things to try

Each link opens a ready-made design.

- [Balance an inverted pendulum](https://hopexist.github.io/Control-Sys-Sim/#tab=ss&source=pendulum&design=lqr) with LQR. The cart first moves the wrong way, as it must.
- [Tame an unstable reactor](https://hopexist.github.io/Control-Sys-Sim/#preset=reactor&num=10&den=(s-1)(s%2B5)(s%2B20)&kp=35&ki=15&kd=10). Lower the proportional gain and see it run away.
- [Control a heater with dead time](https://hopexist.github.io/Control-Sys-Sim/#preset=heater&num=2&den=10s%2B1&delay=2&kp=1.4&ki=0.14&kd=1), then raise the proportional gain to 4 and see how fragile it gets.
- [Compare the tuning methods](https://hopexist.github.io/Control-Sys-Sim/#tab=compare) and see what the faster ones cost in robustness.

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

## How it is built

TypeScript and Vite, with no UI framework. The only runtime dependencies are two fonts.

| Folder | Contents |
|---|---|
| `src/engine/` | The numerics, with no access to the page |
| `src/views/` | One file for each tool |
| `src/ui/` | Charts, form fields and the block diagram |
| `tests/` | Unit tests against reference values, and browser tests on desktop and phone sizes |

The optimizer runs in a Web Worker, so the page stays responsive. [docs/PLAN.md](docs/PLAN.md) gives the design decisions and their reasons.

## Tests

```
npm run check                  # unit tests, types, build
npx playwright install chromium   # once
npm run e2e                    # browser tests
```

The browser tests include accessibility checks of every tool in both themes.

## License

[MIT](LICENSE). The fonts, [B612](https://github.com/polarsys/b612) and [STIX Two](https://github.com/stipub/stixfonts), are under the SIL Open Font License 1.1.
