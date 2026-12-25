# Overnight prompt

Paste everything in the block into a Claude Code session on this repository, with permissions set so that it does not stop to ask. Change the hours on the first line if you like.

```text
/loop Work on this repository without me for up to 8 hours. I am asleep: do not ask questions, make the decisions yourself, and record them. You may edit code, install npm and pip packages, run tests, commit, and push.

START
- Read CLAUDE.md, docs/PLAN.md and docs/PROGRESS.md (create it if missing: start time, done, next, decisions).
- If main lacks src/engine, base your work on origin/claude/busy-feynman-lfy6m4. Work on the branch this session was given; if none, create claude/overnight.
- Run npm ci, npm run check and npm run e2e -- --trace off. Fix anything red before adding features.

EACH ROUND: take the first unfinished item, and finish it before the next.
1. Write down in PROGRESS.md what "done" means for it.
2. Build it. Check engine work against SciPy, python-control or a closed-form answer, never against its own output.
3. Use the frontend-design and dataviz skills for anything visible. Look at screenshots at 1360 px and 390 px, light and dark, and fix what looks wrong.
4. Run the code-review skill on the diff and fix real findings.
5. Run npm run check and the browser tests. Commit only when green, push, and update PROGRESS.md.

BACKLOG
1. Frequency response tool: Bode and Nyquist plots with gain and phase margins marked, exact dead time.
2. Robustness test in Compare tuning: vary plant gain, time constants and dead time by ±20 %, and show the spread of responses and the worst case for each method.
3. More tuning rules: Cohen–Coon and SIMC, each saying when it does not apply.
4. Measurement noise in the PID tool, seeded so runs repeat, with an adjustable derivative filter.
5. Lead–lag compensator in the root-locus tool, with a pole and zero you can drag.
6. Discrete-time PID: choose a sample time, see the sampled response and when it turns unstable.
7. Fit a first-order-plus-dead-time model to step data pasted as CSV, and use it as the plant.
8. Short explanations beside each tool, with one worked example per tool.
9. Accessibility and speed pass: keyboard only, screen reader names, contrast, slider response under 50 ms.
When the list is done: look for bugs with unusual plants, fix them with a test each, then stop. Do not invent features to fill time.

RULES
- Never push to main, force-push, open or merge a pull request, delete branches, or change repository settings.
- Never skip or weaken a test, loosen a tolerance, or regenerate reference.json to get green. If a test is wrong, explain why in the commit.
- No secrets, paid services or new accounts. Add a runtime dependency only if writing it yourself would be worse, and record why.
- Stuck on one item after three real attempts? Revert it, write what you learned in PROGRESS.md, and take the next.

STOP when 8 hours have passed since the start time in PROGRESS.md, or the backlog is done. End the loop with everything pushed, and leave a summary: what works, how you checked it, what is unfinished, and which decisions I should look at first.
```
