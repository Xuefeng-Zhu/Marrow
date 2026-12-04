import { expect, test } from '@playwright/test';

// README judge path: Squat > Demo clip, then wait for the 22 s clip to end.
test('Squat demo clip runs to the set summary', async ({ page }) => {
  await page.goto('/');
  await page.getByRole('button', { name: /^Squat/ }).click();
  await page.getByRole('button', { name: 'Demo clip' }).click();
  await expect(page.getByRole('heading', { name: 'Squat: set summary' })).toBeVisible({ timeout: 60_000 });
  const main = page.locator('main');
  await expect(main).toContainText('Sink a little deeper');
  await expect(main).toContainText('Push your knees out');
});
