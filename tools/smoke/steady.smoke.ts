import { expect, test } from '@playwright/test';

// README judge path: I understand > demo clip > Single-leg stance, right leg > confirm > Start.
test('right-leg stance demo clip runs to the result', async ({ page }) => {
  await page.goto('/');
  await page.getByRole('button', { name: 'I understand' }).click();
  await page.getByRole('radio', { name: 'Try a demo clip (no camera needed)' }).check();
  await page.getByRole('button', { name: /Single-leg stance, right leg/ }).click();
  await page.getByRole('checkbox', { name: /I have read this/ }).check();
  await page.getByRole('button', { name: 'Start' }).click();
  await expect(page.getByRole('heading', { name: 'Your result' })).toBeVisible({ timeout: 60_000 });
  await expect(page.locator('main')).toContainText('8.3');
  await expect(page.locator('main')).toContainText('You swayed past the limit.');
});
