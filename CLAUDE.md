# Control Systems Simulator

Static web app: PID, state-space and root-locus tools with step-response plots, plus a tuning comparison (Ziegler–Nichols against numerical optimization). Vite and TypeScript, no UI framework, no runtime dependency except two fonts. `docs/PLAN.md` holds the design decisions and their reasons.

## Commands

```
npm run dev         # development server
npm run check       # unit tests, type check, build. Run before every commit
npm run e2e -- --trace off   # browser tests, desktop and phone (builds first)
npx vitest run tests/unit/engine.test.ts    # one file
```

Vite allows one preview server per project. Stop a running `npm run preview` before `npm run e2e`.

`tests/unit/reference-extra.json` holds the reference values for later features. Extend `scripts/make_reference_extra.py` and run it the same way.

`tests/unit/reference.json` is generated: `pip install scipy control && python scripts/make_reference.py`. Never edit it by hand, and never regenerate it to make a failing test pass.

## Layout

- `src/engine/` is pure numerics with no DOM access. `poly` → `tf` → `simulate`, `rootlocus`, `statespace`, `frequency`, `sampled`, `leadlag`, `noise`, `fit`, `tuning` → `robust` → `compare`.
- `src/state.ts` holds one flat state object of primitives, the presets, and the URL encoding.
- `src/ui/` holds charts, form fields, the block diagram and number formatting.
- `src/views/` has one file per tool. A view builds its DOM once and then only updates it in `update(state, plant)`.
- `src/compare.worker.ts` runs the optimizer off the main thread.

## Conventions that are easy to break

- Polynomials are coefficient arrays in **descending** powers: `[1, 3, 2]` is s² + 3s + 2.
- PID is parallel form, `Kp + Ki/s + Kd·s/(Tf·s + 1)` with `Tf = Kd/(Kp·N)`. N is the state key `filter`. The tuning rules assume `FILTER_N` = 10. Textbook rules use Kp, Ti, Td; convert with `fromStandard`.
- With a sample time (`ts`), the PID tool uses `sampled.ts`: exact between samples, backward differences in the controller.
- Dead time is exact in simulation, margins and sensitivity. It is a Padé approximation in closed-loop poles, root locus and state space, and the UI must say so where it shows.
- `NaN` means "never happened" (such as settling time) and prints as a dash. `Infinity` means "no limit".
- Plants must be strictly proper. `readPlant` returns a message for the user instead of throwing.
- Plants can have negative gain or be unstable. Use `actionSign`, and test new features on every preset.
- A new state key goes in `DEFAULTS`. Add its choices or its sign rule there too, because URLs are untrusted input.
- Build DOM with `h()` and `svg()`, which create text nodes. Do not use `innerHTML`.

## Checking numerical work

Test new engine code against SciPy, python-control or a closed-form answer, not against its own earlier output. The optimizer must stay deterministic.

The comparison must stay fair: same loop, horizon and metrics for each method. The headline has to be true when Ziegler–Nichols wins, fails or does not apply.

## Interface rules

- Each tuning method keeps one pen colour in every chart: `--pen-zn`, `--pen-opt`, `--pen-alt` (the chosen second rule), `--pen-mine`. They passed a colour-blind check in both themes, so re-check if you change one.
- Worked examples live in `src/ui/guide.ts`. Figures in `see` must appear in the tool, and a browser test checks them.
- Everything the reader sets goes in the right column, and everything it causes on the left. The main plot and its verdict must fit in 1366 × 700; a browser test checks this.
- On a phone, the buttons in panels are at least 44 px high, and the score table shows every method without scrolling.
- Dark colours appear twice in `style.css` (theme button, and system setting). Change both.
- B612 is for the interface. STIX Two (`.math`, `.formula`) is for mathematics only.
- Text is sentence case, plain and short. Errors say what to fix.
- `tests/e2e/a11y.spec.ts` runs axe on every tool in both themes. Add new screens to its list.
- Look at a screenshot at 1360 px and 390 px, light and dark, before calling a visual change done.
