import AxeBuilder from '@axe-core/playwright';
import { expect, test } from '@playwright/test';

const screens = ['', '#limit=true&noise=1&ts=0.1&kp=60', '#tab=ss', '#tab=ss&source=custom&est=true', '#tab=locus&shape=lead', '#tab=freq', '#tab=compare', '#tab=fit', '#den=(s'];

for (const colorScheme of ['light', 'dark'] as const) {
  test(`no accessibility problems, ${colorScheme}`, async ({ browser }, info) => {
    test.setTimeout(60_000);
    const context = await browser.newContext({ ...info.project.use, colorScheme, reducedMotion: 'reduce' });
    for (const hash of screens) {
      const page = await context.newPage();
      await page.goto(`/${hash}`);
      await expect(page.locator('.verdict')).toBeVisible();
      await expect(page.locator('[aria-busy=true]')).toHaveCount(0, { timeout: 20_000 });
      const { violations } = await new AxeBuilder({ page }).analyze();
      expect(violations.map((v) => `${hash} ${v.id}: ${v.nodes.map((n) => n.target).join(', ')}`)).toEqual([]);
      await page.close();
    }
    await context.close();
  });
}

test('everything works from the keyboard', async ({ page, isMobile }) => {
  test.skip(isMobile, 'a phone has no Tab key');
  const at = () => page.evaluate(() => {
    const e = document.activeElement!;
    return e.getAttribute('aria-label') ?? (e as HTMLInputElement).labels?.[0]?.textContent ?? e.textContent ?? '';
  });
  const reach = async (name: RegExp) => {
    for (let i = 0; i < 60; i++) {
      await page.keyboard.press('Tab');
      if (name.test(await at())) return;
    }
    throw new Error(`Tab never reaches ${name}`);
  };
  await page.goto('/');
  await reach(/^PID$/);
  await page.keyboard.press('ArrowRight');
  await page.keyboard.press('ArrowRight');
  await expect(page.getByRole('tab', { name: 'Root locus' })).toBeFocused();
  // Lead–lag, then its zero: what the mouse does by dragging the tag.
  await reach(/Nothing/);
  await page.keyboard.press('ArrowLeft');
  await expect(page.locator('[data-handle=zc]')).toHaveCount(1);
  await reach(/zero.*slider/i);
  const tag = page.locator('[data-handle=zc]');
  const before = await tag.getAttribute('cx');
  await page.keyboard.press('ArrowRight');
  await expect.poll(() => tag.getAttribute('cx')).not.toBe(before);

  await page.goto('/#tab=pid');
  // Only the hash changes, so wait for the switch, or Tab lands in the old tool.
  await expect(page.getByRole('tab', { name: 'PID' })).toHaveAttribute('aria-selected', 'true');
  await reach(/^Output|step response/i);
  await page.keyboard.press('ArrowRight');
  await expect(page.locator('.tip').first()).toBeVisible();
  await page.keyboard.press('Escape');
  await expect(page.locator('.tip').first()).toBeHidden();
  await reach(/Show step 1/);
  await page.keyboard.press('Enter');
  await expect(page.getByRole('spinbutton', { name: 'Proportional gain' })).toHaveValue('2');
});
