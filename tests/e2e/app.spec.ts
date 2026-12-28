import { type Page, expect, test } from '@playwright/test';
import { GUIDES } from '../../src/ui/guide';

const errors: string[] = [];
test.beforeEach(({ page }) => {
  errors.length = 0;
  page.on('pageerror', (e) => errors.push(e.message));
  page.on('console', (m) => m.type() === 'error' && errors.push(m.text()));
});
test.afterEach(() => expect(errors).toEqual([]));

const verdict = (page: Page) => page.locator('.verdict');
const tab = (page: Page, name: string) => page.getByRole('tab', { name });

test('PID: changing gains changes the response and the verdict', async ({ page }) => {
  await page.goto('/');
  await expect(verdict(page)).toContainText('Stable. Settles in');
  const trace = page.locator('.trace').first();
  const before = await trace.getAttribute('d');
  await page.getByRole('spinbutton', { name: 'Proportional gain' }).fill('60');
  await expect(verdict(page)).toContainText('Unstable');
  // The chart draws one frame after the verdict.
  await expect.poll(() => trace.getAttribute('d')).not.toBe(before);
  await page.getByRole('button', { name: 'Use Ziegler–Nichols gains' }).click();
  await expect(verdict(page)).toContainText('Stable');
  await expect(page.getByRole('spinbutton', { name: 'Proportional gain' })).toHaveValue('4.8');
});

test('PID: a bad plant is explained and the last good one stays', async ({ page }) => {
  await page.goto('/');
  const den = page.getByRole('textbox', { name: 'Plant denominator' });
  await den.fill('(s+1');
  await expect(page.getByText('A bracket is not closed.')).toBeVisible();
  await expect(page.locator('.trace').first()).toBeVisible();
  await den.fill('s^2+0.4s+1');
  await expect(den).not.toHaveAttribute('aria-invalid', 'true');
  await expect(page.getByLabel('Plant', { exact: true })).toHaveValue('custom');
});

test('every preset starts stable in the PID tool', async ({ page }) => {
  await page.goto('/');
  const preset = page.getByLabel('Plant', { exact: true });
  for (const id of ['lags', 'motor', 'heater', 'spring', 'boiler', 'reactor']) {
    await preset.selectOption(id);
    await expect(page).toHaveURL(id === 'lags' ? /\/$/ : new RegExp(`preset=${id}`));
    await expect(verdict(page), id).toContainText('Stable. Settles');
  }
});

test('state space: places poles, runs LQR, estimates, and reports bad matrices', async ({ page }) => {
  await page.goto('/#tab=ss');
  await expect(verdict(page)).toContainText('Settles in');
  await page.getByLabel('Model').selectOption('pendulum');
  await expect(page.getByRole('textbox', { name: 'Matrix A' })).toHaveValue(/45\.7333/);
  await expect(verdict(page)).toContainText('Settles in');
  await page.getByRole('radio', { name: 'LQR' }).check();
  await expect(verdict(page)).toContainText('Settles in');
  await page.getByText('Estimate the states').click();
  await expect(page.locator('.legend').getByText('Estimated output')).toBeVisible();
  await page.getByRole('textbox', { name: 'Matrix B' }).fill('1\n2');
  await expect(page.getByText('B must have 4 rows and 1 column.')).toBeVisible();
});

test('root locus: slider and dragging both set the gain', async ({ page, isMobile }) => {
  await page.goto('/#tab=locus');
  await expect(page.getByText('±1.73j at K = 8')).toBeVisible();
  const k = page.getByRole('spinbutton', { name: 'Loop gain' });
  await k.fill('9');
  await expect(verdict(page)).toContainText('Unstable');
  if (isMobile) return;
  const box = (await page.locator('.splane').boundingBox())!;
  const pole = (await page.locator('.grab').last().boundingBox())!;
  await page.mouse.move(pole.x + pole.width / 2, pole.y + pole.height / 2);
  await page.mouse.down();
  await page.mouse.move(box.x + box.width * 0.62, box.y + box.height * 0.4, { steps: 8 });
  await page.mouse.up();
  await expect(verdict(page)).toContainText('Stable');
  expect(Number(await k.inputValue())).toBeLessThan(8);
});

test('root locus: lead–lag compensator, by slider and by dragging', async ({ page, isMobile }) => {
  await page.goto('/#tab=locus&preset=custom&num=1&den=s%5E2&k=40');
  await expect(verdict(page)).toContainText('edge of instability');
  await page.getByRole('radio', { name: 'Lead–lag' }).check();
  await expect(verdict(page)).toContainText('Stable');
  const zero = page.getByRole('spinbutton', { name: /Compensator zero/ });
  await zero.fill('20');
  await expect(page.getByText(/^Lag: raises the gain 2-fold/)).toBeVisible();
  await expect(verdict(page)).toContainText('Unstable');
  await zero.fill('1');
  await expect(page.getByText(/^Lead: adds up to 54.9°/)).toBeVisible();
  const loopGain = page.getByRole('spinbutton', { name: 'Loop gain' });
  // A cancelled drag must not swallow the next tap.
  await page.locator('[data-handle=zc]').dispatchEvent('pointerdown', { pointerId: 1, pointerType: 'touch' }).catch(() => {});
  await page.locator('.splane svg').first().dispatchEvent('pointercancel', { pointerId: 1 });
  await page.locator('.splane svg').first().click({ position: { x: 60, y: 60 } });
  await expect(loopGain).not.toHaveValue('40');
  await loopGain.fill('40');
  if (isMobile) return;
  // The plot redraws after the last change, so wait until the tag holds still.
  let tag = { x: 0, y: 0, width: 0, height: 0 };
  await expect(async () => {
    const [a, b] = [await page.locator('[data-handle=zc]').boundingBox(), await page.locator('[data-handle=zc]').boundingBox()];
    expect(a).not.toBeNull();
    expect(b).toEqual(a);
    tag = a!;
  }).toPass();
  await page.mouse.move(tag.x + tag.width / 2, tag.y + tag.height / 2);
  await page.mouse.down();
  await page.mouse.move(tag.x + tag.width / 2 - 60, tag.y + tag.height / 2, { steps: 6 });
  await page.mouse.up();
  await expect.poll(async () => Number(await zero.inputValue())).toBeGreaterThan(2);
  await expect(loopGain).toHaveValue('40');
});

test('frequency: marks margins, counts poles, and follows the gains', async ({ page }) => {
  await page.goto('/#tab=freq');
  await expect(verdict(page)).toContainText('stable when closed');
  await expect(page.getByText(/^Phase margin 62\.6/)).toBeVisible();
  await page.getByRole('spinbutton', { name: 'Proportional gain' }).fill('60');
  await expect(verdict(page)).toContainText('2 poles in the right half-plane');
  await page.getByRole('radio', { name: 'Plant alone' }).check();
  await expect(verdict(page)).toContainText('The plant under plain feedback is stable');
});

test('compare: optimizes, scores, and hands gains to the PID tool', async ({ page }) => {
  await page.goto('/#tab=compare');
  await expect(verdict(page)).toContainText('Optimization cuts ITAE', { timeout: 30000 });
  await expect(page.locator('.scores tbody tr').first().locator('td')).toHaveCount(4);
  await page.getByRole('button', { name: 'Use gains from Optimized in the PID tool' }).click();
  await expect(tab(page, 'PID')).toHaveAttribute('aria-selected', 'true');
  await expect(verdict(page)).toContainText('Stable. Settles');
});

test('compare: says why Ziegler–Nichols has no answer', async ({ page }) => {
  await page.goto('/#tab=compare');
  await page.getByLabel('Plant', { exact: true }).selectOption('spring');
  await expect(verdict(page)).toContainText('Ziegler–Nichols gives no answer', { timeout: 30000 });
});

test('a shared link restores the design, and junk in it is ignored', async ({ page }) => {
  await page.goto('/#preset=custom&num=3&den=s%5E2%2B2s%2B3&kp=1.25&zeta=-4&tab=nope');
  await expect(page.getByRole('spinbutton', { name: 'Proportional gain' })).toHaveValue('1.25');
  await expect(page.getByRole('textbox', { name: 'Plant denominator' })).toHaveValue('s^2+2s+3');
  await expect(tab(page, 'PID')).toHaveAttribute('aria-selected', 'true');
});

test('keyboard moves between tools and along the plot', async ({ page }) => {
  await page.goto('/');
  await tab(page, 'PID').focus();
  await page.keyboard.press('ArrowRight');
  await expect(tab(page, 'State space')).toBeFocused();
  await page.keyboard.press('ArrowLeft');
  await expect(verdict(page)).toContainText('Stable');
  await page.locator('.chart svg[tabindex]').first().focus();
  await page.keyboard.press('Shift+ArrowRight');
  await expect(page.locator('.tip').first()).toContainText('3 s');
});

test('nothing overflows the page in any tool', async ({ page }) => {
  for (const hash of ['', '#tab=ss&source=pendulum', '#tab=locus&shape=pid', '#tab=locus&shape=lead', '#ts=0.5', '#tab=fit', '#tab=compare', '#tab=freq&delay=2', '#preset=reactor&den=(s-1)(s%2B5)(s%2B20)&num=10&limit=true', '#limit=true&noise=3&num=2&den=10s%2B1&delay=2&kp=1.4&ki=0.14&kd=1']) {
    await page.goto('/');
    await page.goto(`/${hash}`);
    await expect(verdict(page)).toBeVisible();
    await expect(page.locator('[aria-busy]')).toHaveCount(0, { timeout: 30000 });
    expect(await page.evaluate(() => document.documentElement.scrollWidth - innerWidth), hash).toBeLessThanOrEqual(0);
  }
});

test('the theme choice survives a reload', async ({ page }) => {
  await page.goto('/');
  await page.getByRole('button', { name: 'Dark theme' }).click();
  await page.reload();
  await expect(page.locator('html')).toHaveAttribute('data-theme', 'dark');
  await expect(page.getByRole('button', { name: 'Light theme' })).toBeVisible();
});

test('compare: robustness test covers the varied plants', async ({ page }) => {
  await page.goto('/#tab=compare');
  const section = page.locator('section', { has: page.getByRole('heading', { name: 'When the plant is not what you modelled' }) });
  await expect(section.locator('.multiples figure')).toHaveCount(4, { timeout: 15000 });
  await expect(section).toContainText('9 plants');
  await expect(section.getByRole('row', { name: /Unstable plants/ })).toContainText('None');
  await page.getByLabel('Plant', { exact: true }).selectOption('heater');
  await expect(section).toContainText('27 plants', { timeout: 15000 });
  await expect(section.getByRole('row', { name: /Unstable plants/ })).toContainText('1 of 27');
});

test('compare: swaps the second rule', async ({ page }) => {
  await page.goto('/#tab=compare');
  const table = page.getByRole('table').first();
  await expect(table.getByRole('columnheader', { name: 'SIMC' })).toBeVisible({ timeout: 15000 });
  await page.getByLabel('Second rule').selectOption('cc');
  await expect(table.getByRole('columnheader', { name: 'Cohen–Coon' })).toBeVisible({ timeout: 15000 });
  await page.getByLabel('Plant', { exact: true }).selectOption('motor');
  await expect(table).toContainText('the plant integrates', { timeout: 15000 });
});

test('pid: noise repeats, and a lower filter setting calms the control signal', async ({ page }) => {
  await page.goto('/#noise=2');
  const shake = page.locator('dl div', { hasText: 'Shake from noise' }).locator('dd');
  const read = async () => Number(await shake.textContent());
  const first = await read();
  expect(first).toBeGreaterThan(0);
  await page.reload();
  expect(await read()).toBe(first);
  await page.getByRole('button', { name: 'Try other noise' }).click();
  await expect(shake).not.toHaveText(String(first));
  await page.getByRole('spinbutton', { name: 'Derivative filter N' }).fill('2');
  await expect.poll(read).toBeLessThan(first / 2);
  await page.getByLabel('Plant', { exact: true }).selectOption('reactor');
  await expect(page.getByRole('spinbutton', { name: 'Derivative filter N' })).toHaveValue('10');
  await page.getByRole('spinbutton', { name: /Measurement noise/ }).fill('0');
  await expect(shake).toHaveCount(0);
});

test('pid: a slow sample time makes the loop unstable, and the tool names the limit', async ({ page }) => {
  await page.goto('/');
  const ts = page.getByRole('spinbutton', { name: /Sample time in seconds/ });
  await ts.fill('0.3');
  await expect(verdict(page)).toContainText('Stable');
  const limit = Number.parseFloat((await page.locator('dl div', { hasText: 'Longest sample time' }).locator('dd').textContent())!);
  expect(limit).toBeCloseTo(1.04, 1);
  await ts.fill(String(limit * 1.05));
  await expect(verdict(page)).toContainText(`Sample faster than every ${limit} s`);
  await ts.fill('0');
  await expect(page.getByText('Longest sample time')).toHaveCount(0);
});

test('fit data: the example gives a model that the PID tool can use', async ({ page }) => {
  await page.goto('/');
  await tab(page, 'Fit data').click();
  await expect(verdict(page)).toContainText('The model explains');
  await page.getByRole('button', { name: 'Use this model as the plant' }).click();
  await expect(tab(page, 'PID')).toHaveAttribute('aria-selected', 'true');
  await expect(page.getByRole('textbox', { name: 'Plant denominator' })).toHaveValue(/^1\d\.\d+s\+1$/);
  await expect(verdict(page)).toContainText('Stable. Settles in');
});

test('fit data: pasted rows, and messages that say what to fix', async ({ page }) => {
  await page.goto('/#tab=fit');
  const box = page.getByRole('textbox', { name: 'Recorded data as CSV' });
  await page.getByRole('button', { name: 'Clear the data' }).click();
  await expect(box).toBeFocused();
  await expect(box).toHaveValue('');
  await expect(verdict(page)).toContainText('No model yet. Paste rows');
  await expect(page.getByRole('button', { name: 'Use this model as the plant' })).toBeDisabled();
  await box.fill('0,1\n1,x');
  await expect(page.locator('.error', { hasText: 'Row 2: “x” is not a number.' })).toBeVisible();
  // Gain 3, time constant 4 s, dead time 1 s, input step of 2 at t = 100 s.
  const rows = Array.from({ length: 60 }, (_, i) => `${98 + i / 2};${String(7 + (i / 2 > 3 ? 6 * (1 - Math.exp(-(i / 2 - 3) / 4)) : 0)).replace('.', ',')}`);
  await box.fill(rows.join('\n').replace(/^(\d+)\.5;/gm, '$1,5;'));
  await page.getByRole('textbox', { name: 'Time of the step' }).fill('100');
  await page.getByRole('textbox', { name: 'Change of the input' }).fill('2');
  await expect(verdict(page)).toContainText('explains 100 % of the movement: gain 3, time constant 4 s, dead time 1 s.');
  await page.getByRole('textbox', { name: 'Change of the input' }).fill('0');
  await expect(page.locator('.error', { hasText: 'It cannot be 0' })).toBeVisible();
});

test('fit data: its example leaves the plant of the other tools alone', async ({ page }) => {
  await page.goto('/#tab=fit&preset=motor&num=10&den=s(s%2B1)(s%2B10)');
  await page.getByRole('button', { name: 'Show step 2' }).click();
  await expect(verdict(page)).toContainText('7.45');
  await tab(page, 'PID').click();
  await expect(page.getByRole('textbox', { name: 'Plant denominator' })).toHaveValue('s(s+1)(s+10)');
});

for (const [name, guide] of Object.entries(GUIDES)) {
  test(`worked example, ${name}: the tool shows every figure in the text`, async ({ page }) => {
    await page.goto(`/#tab=${name}`);
    for (const [i, step] of guide.steps.entries()) {
      await page.getByRole('button', { name: `Show step ${i + 1}` }).click();
      for (const figure of step.see) {
        expect(step.text).toContain(figure.replace(' °', '°'));
        await expect(page.locator('.status, .readout, .scores').filter({ hasText: figure }).first()).toBeVisible({ timeout: 20_000 });
      }
    }
  });
}

test('pid: the longest sample time also appears for a plant where the search is slow', async ({ page }) => {
  await page.goto('/#den=(s%2B1)^8&kp=1&ki=0.2&kd=0.5&ts=0.05');
  await page.getByRole('spinbutton', { name: 'Proportional gain' }).fill('1.1');
  const limit = page.locator('dl div', { hasText: 'Longest sample time' }).locator('dd');
  await expect(limit).toHaveText(/^\d.* s$/);
  await page.getByRole('spinbutton', { name: 'Proportional gain' }).fill('1');
  await expect(limit).toHaveText('3.13 s');
});

test('state space: a dead time that a fast design feels is kept and declared', async ({ page }) => {
  const note = page.getByText('second-order approximation').filter({ visible: true });
  await page.goto('./#preset=custom&num=1&den=s%2B1&delay=0.0005&tab=ss&design=lqr&q=1&r=1');
  await expect(page.locator('.status:visible')).toContainText('Settles');
  await expect(note).toHaveCount(0);
  await page.goto('./#preset=custom&num=1&den=s%2B1&delay=0.0005&tab=ss&design=lqr&q=10000&r=0.01');
  await expect(note).not.toHaveCount(0);
});

test('pid: margins of a stable loop never read as infinite or negative', async ({ page }) => {
  await page.goto('./#preset=custom&num=1&den=s%2B1&tab=pid&kp=0.5&ki=0&kd=0');
  await expect(page.locator('.readout:visible').filter({ hasText: 'Phase margin' })).toContainText('No limit');
});

test('the plot and the verdict fit on a laptop screen in every tool', async ({ page, isMobile }) => {
  test.skip(isMobile, 'a phone stacks everything');
  await page.setViewportSize({ width: 1366, height: 700 });
  for (const tab of ['pid', 'ss', 'locus', 'freq', 'compare', 'fit']) {
    await page.goto('about:blank');
    await page.goto(`./#tab=${tab}`);
    await expect(page.locator('[aria-busy=true]')).toHaveCount(0, { timeout: 30000 });
    const box = (await page.locator('.lead .verdict').boundingBox())!;
    expect(box.y + box.height, tab).toBeLessThanOrEqual(700);
  }
});

test('the guide button leads to the worked example', async ({ page }) => {
  await page.goto('./');
  await page.getByRole('button', { name: 'Guide' }).click();
  await expect(page.getByRole('heading', { name: 'How to read this' })).toBeInViewport();
  await page.keyboard.press('Tab');
  await expect(page.getByRole('button', { name: 'Show step 1' })).toBeFocused();
});

test('pid: reset brings back the gains of the chosen plant', async ({ page }) => {
  await page.goto('./#preset=heater&num=2&den=10s%2B1&delay=2&kp=1.4&ki=0.14&kd=1');
  const reset = page.getByRole('button', { name: 'Reset gains' });
  const kp = page.getByRole('spinbutton', { name: 'Proportional gain' });
  await expect(reset).toBeDisabled();
  await kp.fill('9');
  await reset.click();
  await expect(kp).toHaveValue('1.4');
  // A plant that the reader typed has no gains to go back to.
  await page.getByRole('textbox', { name: 'Plant numerator' }).fill('3');
  await expect(reset).toBeHidden();
});

test('a wrong plant shows its message without moving the plot', async ({ page }) => {
  await page.goto('./');
  const top = () => page.locator('.lead').evaluate((e) => e.getBoundingClientRect().top + scrollY);
  const before = await top();
  await page.getByRole('textbox', { name: 'Plant denominator' }).fill('(s');
  await expect(page.getByText('A bracket is not closed.')).toBeVisible();
  expect(Math.abs((await top()) - before)).toBeLessThan(2);
});

test('compare: every method is in view at once, on a phone too', async ({ page }) => {
  await page.goto('./#tab=compare');
  const table = page.locator('.scores').first();
  await expect(table).toBeVisible({ timeout: 30000 });
  expect(await table.evaluate((t) => t.parentElement!.scrollWidth - t.parentElement!.clientWidth)).toBeLessThanOrEqual(1);
});

test('pid: the response from before a change stays as a faint line', async ({ page }) => {
  await page.goto('./');
  const chart = page.locator('.lead');
  await expect(chart.locator('.trace')).toHaveCount(1);
  await expect(chart.locator('.ghost')).toHaveCount(0);
  const first = await chart.locator('.trace').getAttribute('d');
  // The test itself is not part of the design, so a new plot length adds no line.
  await page.getByRole('spinbutton', { name: 'Plot length' }).fill('20');
  await expect.poll(() => chart.locator('.trace').getAttribute('d')).not.toBe(first);
  await expect(chart.locator('.ghost')).toHaveCount(0);
  await page.waitForTimeout(900);
  const before = (await chart.locator('.trace').getAttribute('d'))!;
  await page.getByRole('spinbutton', { name: 'Integral gain' }).fill('0.99');
  await expect(page.locator('.legend').first()).toContainText('Before the change');
  // A tiny change keeps the scale, so the old curve is drawn where it was.
  await expect.poll(async () => (await chart.locator('.ghost').getAttribute('d'))!.slice(0, 200)).toBe(before.slice(0, 200));
  await page.getByLabel('Plant', { exact: true }).selectOption('motor');
  await expect(chart.locator('.ghost')).toHaveCount(0);
});

test('figures explain themselves on request, in every tool', async ({ page }) => {
  await page.goto('./');
  const meaning = page.getByText('Below 2 is robust');
  await expect(meaning).toBeHidden();
  await page.getByRole('button', { name: 'Explain these figures' }).click();
  await expect(meaning).toBeVisible();
  await page.getByRole('tab', { name: 'Frequency' }).click();
  await expect(page.getByText('Extra dead time the loop can take')).toBeVisible();
  const button = page.getByRole('button', { name: 'Explain these figures' });
  await expect(button).toHaveAttribute('aria-pressed', 'true');
  await button.click();
  await expect(page.getByText('Extra dead time the loop can take')).toBeHidden();
});

test('the block diagram never runs into its output', async ({ page }) => {
  for (const hash of ['kp=4.82&ki=2.65&kd=2.18', 'kp=4.82&ki=2.65&kd=2.18&limit=true&ts=0.05', 'tab=compare', 'tab=ss', 'tab=ss&est=true', 'tab=locus&shape=lead', 'preset=reactor&num=10&den=(s-1)(s%2B5)(s%2B20)&kp=35.5&ki=15.5&kd=10.5']) {
    await page.goto('about:blank');
    await page.goto(`./#${hash}`);
    const gap = await page.locator('.loop').evaluate((e) => e.lastElementChild!.getBoundingClientRect().left - e.querySelector('.tap')!.getBoundingClientRect().right);
    expect(gap, hash).toBeGreaterThan(5);
  }
});
