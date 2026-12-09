import { expect, test } from '@playwright/test';

async function expectCoverageLayout(page, width) {
  const { contentWidth, map, reports, fits } = await page.evaluate(() => {
    const content = document.querySelector('.noc-shell').getBoundingClientRect();
    return {
      contentWidth: content.width,
      map: document.querySelector('#coverage-map').getBoundingClientRect().toJSON(),
      reports: document.querySelector('#observer-reports').getBoundingClientRect().toJSON(),
      fits: document.documentElement.scrollWidth <= innerWidth,
    };
  });
  expect(fits).toBe(true);
  if (width >= 1088) {
    expect(contentWidth).toBeGreaterThan(width * 0.94);
    expect(reports.top).toBeCloseTo(map.top);
    expect(reports.left).toBeGreaterThan(map.right);
    expect(map.width).toBeGreaterThan(reports.width);
  } else {
    expect(reports.top).toBeGreaterThan(map.bottom);
    expect(reports.left).toBeCloseTo(map.left);
    expect(reports.width).toBeCloseTo(map.width);
  }
}

test('coverage uses desktop width and stacks when the available space narrows', async ({ page }) => {
  await page.goto('/app');
  await expect(page.locator('#observer-map')).toBeVisible();
  for (const width of [1920, 1440, 1224, 1088, 1024, 768, 390, 320]) {
    await test.step(`${width}px available width`, async () => {
      await page.setViewportSize({ width, height: 900 });
      await expectCoverageLayout(page, width);
      expect((await page.locator('#new-session-button').boundingBox()).height).toBeGreaterThanOrEqual(44);
    });
  }
});

for (const width of [1440, 390]) {
  test(`guided check and read-only share retain controls at ${width}px`, async ({ page, context }, testInfo) => {
    await page.setViewportSize({ width, height: 900 });
    await context.grantPermissions(['clipboard-read', 'clipboard-write']);
    const errors = [];
    page.on('pageerror', error => errors.push(error.message));
    await page.goto('/app');
    const code = page.locator('#session-code');
    await expect(code).toHaveText('No active code');
    await expect(page.getByRole('link', { name: 'Back to UKMesh' })).toBeVisible();
    await page.getByRole('button', { name: 'Generate code', exact: true }).click();
    await expect(code).toHaveText(/^MHC-[A-F0-9]{6}$/);
    await expect(page.locator('#check-guidance')).toContainText('connection is offline');
    await expect(page.locator('[aria-current="step"]')).toContainText('Send to your channel');
    await expectCoverageLayout(page, width);
    await page.screenshot({ path: testInfo.outputPath(`workspace-${width}.png`) });
    const firstCode = await code.textContent();
    await page.locator('#copy-session-code').click();
    expect(await page.evaluate(() => navigator.clipboard.readText())).toBe(firstCode);
    await page.locator('#new-session-button').click();
    await expect(code).not.toHaveText(firstCode);
    const sessionId = await page.evaluate(() => sessionStorage.getItem('mesh-health-check-session-id'));
    await page.locator('#observer-customization > summary').click();
    await expect(page.locator('#observer-allowlist')).toBeVisible();
    await page.locator('#session-details > summary').click();
    await expect(page.locator('#session-status')).toBeVisible();
    await page.locator('#ui-theme-toggle').click();
    await expect(page.locator('body')).toHaveAttribute('data-ui-theme', 'light');
    await expectCoverageLayout(page, width);
    await page.screenshot({ path: testInfo.outputPath(`guided-${width}.png`), fullPage: true });

    let writes = 0;
    page.on('request', request => { if (request.method() === 'POST' && /\/api\/sessions/.test(request.url())) writes++; });
    await page.goto(`/share/${sessionId}`);
    await expect(page.locator('#session-code')).toHaveText(/^MHC-/);
    await expect(page.locator('#check-guidance')).toContainText('saved result');
    await expect(page.locator('#new-session-button')).toBeHidden();
    await expect(page.locator('#start-own-check-link')).toBeVisible();
    expect(writes).toBe(0);
    await expectCoverageLayout(page, width);
    await page.screenshot({ path: testInfo.outputPath(`shared-${width}.png`), fullPage: true });
    expect(errors).toEqual([]);
  });
}
