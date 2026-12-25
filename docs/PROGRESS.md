# Progress of the overnight run

- **Start:** 2026-12-25 19:37 UTC. **Hard stop:** 2026-12-26 03:37 UTC.
- **Branch:** `claude/busy-feynman-lfy6m4`
- **Baseline:** 65 unit tests and 22 browser tests passed before any change.

## Backlog

| # | Item | State |
|---|---|---|
| 1 | Frequency response | Done |
| 2 | Robustness spread in Compare tuning | Done |
| 3 | Cohen–Coon and SIMC rules | Done |
| 4 | Measurement noise and filter | Done |
| 5 | Lead–lag in root locus | Done |
| 6 | Discrete-time PID | Done |
| 7 | Fit a model to step data | Done |
| 8 | Explanations and worked examples | Done |
| 9 | Accessibility and speed | Done |

After the backlog, a search with random plants compared methods that do not depend on each other. It found the bugs below. Each has a test.

| Bug | Fix |
|---|---|
| The sampled-stability check could hang on a fast unstable plant | It stops at the first overflow |
| Sampled stability was wrong with integrators on a slow time scale, with long dead time, and with very sharp resonances | Time is counted in samples, steps follow the delay, and the sweep stops at each resonance |
| The PID tool judged stability with the Padé approximation, which can be wrong for long dead time | It uses the exact Nyquist count |
| The optimizer found nothing for an undamped spring or a notch | Its first guess no longer sits on the resonance or the zero |
| The optimizer broke its limits, and took over 30 s, with a tiny dead time | Better first guesses, a penalty that grows far beyond the limit, and time steps that do not shrink to the dead time |
| A short dead time was dropped from fast loops that feel it, in the plots and in state space (introduced by the fixes above, found in review) | It is compared with the speed of the closed loop |
| “Scores 4624 % lower” | The percentage is now relative to the optimized score |
| LQR blamed the plant when a tiny dead time ruined the arithmetic | Dead time under a thousandth of the time scale is left out in state space |
| “∞” and negative phase margins on stable loops | “No limit”, and the smallest phase shift in either direction |

## What "done" means

1. **Frequency response.** A fifth tool draws Bode magnitude and phase and the Nyquist curve of the loop. Margins are marked on the curves. Dead time is exact. The numbers match python-control, and a Nyquist count of unstable poles agrees with the closed-loop poles on every preset.
2. **Robustness spread.** For each method, the plant is varied over a fixed grid of gain, time constants and dead time, each at −20 %, nominal and +20 %. A plot per method shows all responses. A table gives the worst score, worst overshoot, and how many variants go unstable. The variants are the same for every method.
3. **Cohen–Coon and SIMC.** The reader picks one second rule to show beside Ziegler–Nichols: SIMC, Cohen–Coon or Tyreus–Luyben. Each gives a reason when it does not apply. The formulas match the published ones.
4. **Measurement noise.** The PID tool can add seeded noise to the measurement, with a set size. The same settings always give the same trace. The derivative filter N is adjustable. The readouts say how much the noise shakes the control signal, and that number matches theory.
5. **Lead–lag compensator.** The root-locus tool offers a compensator with one zero and one pole that can be dragged on the plot or set by sliders. It says whether the result is lead or lag, and how much phase it adds. The locus matches python-control.
6. **Discrete-time PID.** The PID tool can run the controller at a sample time. The output between samples is exact. The tool shows the largest stable sample time. Results match SciPy's exact discretization.
7. **Fit a model to step data.** The reader pastes CSV with time and output, and gives the size of the input step. The tool fits gain, time constant and dead time, plots data against model, says how good the fit is, and can use the model as the plant. Bad input gets a message that says what to fix. The fit recovers known plants, also from noisy data, and agrees with SciPy.
8. **Explanations and worked examples.** Each of the six tools has a short text on what it shows and how to read it, and one worked example with steps to try. A button loads the example. Every number in an example is checked by a test against the engine, so the text cannot go stale.
9. **Accessibility and speed.** Everything works from the keyboard. The lead–lag tags can be dragged with a pointer, and sliders do the same from the keyboard. An automatic check (axe) finds no problem in any tool, in light and dark. One slider step takes under 50 ms of work on every preset in every tool, measured in the browser. The optimizer in Compare tuning runs in the background and is not part of that.

## Decisions

- New reference values go in `tests/unit/reference-extra.json`, made by `scripts/make_reference_extra.py`, so the original fixture stays untouched.
- The Nyquist count treats dead time exactly, so it is an independent check on the Padé-based stability test. They agree on every preset at 21 tunings each.
- The delay margin takes the minimum over all gain crossovers, not only the one with the smallest phase margin. The code review found this.
- The robustness test counts all 9 or 27 combinations of low, nominal and high, not random samples, so the result repeats and the worst corner is always included.
- Six pens cannot pass the colour-blind check together, and six curves crowd the chart. So the second rule is a choice, with SIMC as the default because it is the most robust of the three. The optimizer still starts from all of them.
- SIMC declines plants with left half-plane zeros. Skogestad's cancellation rules for those need judgement, and guessing would misstate the rule.
- Noise is a held random value, 50 per plant time scale, so the same seed gives the same disturbance whatever the gains are. The step figures come from a run without noise, because a settling time in noise means nothing.
- The noise readout is integrated between the jumps. Sampling just after each jump read 15 % too high against the spectrum.
- The compensator is (s + z)/(s + p). It equals a PD controller with a filter, exactly, so the existing simulator runs it.
- The sampled PID uses backward differences for integral and derivative, holds its output between samples, and has no computing delay. The plant is propagated exactly by matrix exponentials.
- Stability of the sampled loop is a Nyquist count around the unit circle. It stays cheap with long dead time, where the state matrix would be large.
- Sampling belongs to the PID tool only. The other tools treat the controller as continuous.
- The fit solves gain and starting level directly for each time constant and dead time, so only two values need a search. A grid finds the start, so there is no initial guess to get wrong.
- The recording is not in the link. It would make the link too long, and it may be private.
- Using a fitted model sets PI gains by SIMC, because the old gains belong to another plant.
- With six tools, the tabs wrap to two rows on a phone. A scrolling row would hide the last one.
- Each step of a worked example is a button that sets the design, so the reader sees the figures appear. The browser tests check that every figure in the text shows up in the tool.
- The accessibility check (axe-core) is a development dependency and part of the browser tests, so a new problem fails the build.
- Without valid input, the last plot stays faintly visible, but its figures are hidden. Faded figures could be read as current.
- On a slow plant, the search for the longest sample time waits for a pause in the dragging and shows “…” until then.
