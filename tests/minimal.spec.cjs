const { test, expect } = require('@playwright/test');
const article = '/2026/11/16/sub40/';
const articleRow = page => page.locator('.post-row').filter({ has: page.locator(`.post-title a[href="${article}"]`) });
test('首页只展示原文摘要和文字列表', async ({ page }) => {
  await page.goto('/');
  await expect(page).toHaveTitle('Lockhart');
  await expect(page.getByRole('heading', { level: 1 })).toHaveText('文章');
  await expect(page.getByRole('heading', { name: '2026', level: 2, exact: true })).toBeVisible();
  await expect(articleRow(page).locator('time')).toHaveText('11 / 16');
  await expect(articleRow(page).locator('.post-summary p')).toHaveText('2026年11月9日，下午5:14，在元扫雷达成原教旨sub40，成绩37.701s。');
  await expect(page.locator('.site-main img')).toHaveCount(0);
  await articleRow(page).getByRole('link', { name: '阅读全文' }).click();
  await expect(page).toHaveURL(/2026\/11\/16\/sub40/);
});
test('完整文章、中文目录与标签链接有效', async ({ page }) => {
  await page.goto(article);
  await expect(page.locator('.prose img')).toHaveCount(5);
  await expect(page.locator('.prose')).toContainText('元网的小游戏和强无猜给了我加强操作和判雷的动机和途径');
  await page.locator('.post-toc summary').click();
  await page.locator('.post-toc').getByRole('link', { name: '淡游', exact: true }).click();
  await expect.poll(() => page.evaluate(() => decodeURIComponent(location.hash))).toBe('#淡游');
  await page.locator('.post-meta').getByRole('link', { name: '扫雷' }).click();
  await expect(page.getByRole('heading', { level: 1 })).toHaveText('标签：扫雷');
  await expect(articleRow(page).getByRole('link', { name: '阅读全文' })).toBeVisible();
  await page.getByRole('link', { name: '归档', exact: true }).click();
  await expect(page.getByRole('heading', { level: 1 })).toHaveText('归档');
});
test('首页和文章页的游戏标签链接指向标签页', async ({ page }) => {
  await page.goto('/');
  await articleRow(page).getByRole('link', { name: '游戏', exact: true }).click();
  await expect(page.getByRole('heading', { level: 1 })).toHaveText('标签：游戏');
  await articleRow(page).getByRole('link', { name: '阅读全文' }).click();
  await page.locator('.post-meta').getByRole('link', { name: '游戏', exact: true }).click();
  await expect(page.getByRole('heading', { level: 1 })).toHaveText('标签：游戏');
});
test('外观选择跨页面持久保存', async ({ page }) => {
  await page.goto('/');
  await page.getByRole('button', { name: '切换到深色外观' }).click();
  await expect(page.locator('html')).toHaveAttribute('data-theme', 'dark');
  await page.goto(article);
  await expect(page.locator('html')).toHaveAttribute('data-theme', 'dark');
  await page.getByRole('button', { name: '切换到浅色外观' }).click();
  await page.reload();
  await expect(page.locator('html')).toHaveAttribute('data-theme', 'light');
});
test('图片可放大、拖动和还原，关闭后返回阅读位置', async ({ page }) => {
  await page.goto(article);
  for (const image of await page.locator('.prose img').all()) {
    await image.scrollIntoViewIfNeeded();
    await expect.poll(() => image.evaluate(img => img.complete && img.naturalWidth > 0)).toBeTruthy();
  }

  const opener = page.getByRole('button', { name: '放大图片：现场', exact: true });
  const dialog = page.getByRole('dialog');
  const zoom = dialog.getByRole('button', { name: '放大图片', exact: true });
  const preview = zoom.locator('img');
  const offset = () => preview.evaluate(img => {
    const matrix = new DOMMatrixReadOnly(getComputedStyle(img).transform);
    return { x: matrix.e, y: matrix.f };
  });

  await opener.click();
  await expect.poll(() => preview.evaluate(img => img.complete && img.naturalWidth > 0)).toBeTruthy();
  await expect(zoom).toHaveCSS('cursor', 'zoom-in');
  await zoom.click();
  await expect(zoom).toHaveCSS('cursor', 'grab');

  const beforeDrag = await offset();
  const box = await zoom.boundingBox();
  const centerX = box.x + box.width / 2;
  const centerY = box.y + box.height / 2;
  await page.mouse.move(centerX, centerY);
  await page.mouse.down();
  await page.mouse.move(centerX + 60, centerY + 40, { steps: 4 });
  await expect(zoom).toHaveCSS('cursor', 'grabbing');
  await page.mouse.up();
  const afterDrag = await offset();
  expect(afterDrag.x).toBeGreaterThan(beforeDrag.x);
  expect(afterDrag.y).toBeGreaterThan(beforeDrag.y);

  await zoom.click();
  await expect(preview).toHaveCSS('transform', 'none');
  await zoom.press('Enter');
  await expect(zoom).toHaveAttribute('aria-pressed', 'true');
  const readPosition = () => page.evaluate(() => window.scrollY);
  const beforeWheel = await readPosition();
  await page.mouse.wheel(0, 480);
  await page.evaluate(() => new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(resolve))));
  expect(await readPosition()).toBe(beforeWheel);

  await page.keyboard.press('Escape');
  await expect(dialog).toBeHidden();
  await expect(opener).toBeFocused();
  expect(await readPosition()).toBe(beforeWheel);
  await opener.click();
  await expect(zoom).toHaveAttribute('aria-pressed', 'false');
});
test('大图适应窗口并可放大到原图尺寸', async ({ page }) => {
  const imagePath = '/images/nzf/chat07.png';
  await page.setViewportSize({ width: 1440, height: 900 });
  await page.goto('/');
  await page.getByRole('heading', { name: /作弊事件/ }).getByRole('link').click();
  await page.locator('.image-open').filter({ has: page.locator(`img[src="${imagePath}"]`) }).click();
  const dialog = page.getByRole('dialog');
  const zoom = dialog.getByRole('button', { name: '放大图片', exact: true });
  const preview = zoom.locator('img');
  await expect.poll(() => preview.evaluate(img => img.complete && img.naturalWidth > 0)).toBeTruthy();
  await expect(preview).toHaveCSS('object-fit', 'contain');
  await expect(dialog.getByRole('link', { name: '打开原图' })).toHaveAttribute('href', new URL(imagePath, page.url()).href);

  const expectFit = async () => {
    const fits = await dialog.evaluate(element => {
      const { left, top, right, bottom } = element.getBoundingClientRect();
      return left >= 0 && top >= 0 && right <= innerWidth && bottom <= innerHeight
        && element.scrollWidth <= element.clientWidth && element.scrollHeight <= element.clientHeight;
    });
    expect(fits).toBe(true);
  };
  await expectFit();
  await page.setViewportSize({ width: 390, height: 844 });
  await expectFit();

  await zoom.click();
  const displayedScale = () => preview.evaluate(img => {
    const fit = Math.min(img.offsetWidth / img.naturalWidth, img.offsetHeight / img.naturalHeight);
    return new DOMMatrixReadOnly(getComputedStyle(img).transform).a * fit;
  });
  await expect.poll(displayedScale).toBeCloseTo(1, 2);
  await page.setViewportSize({ width: 844, height: 390 });
  await expect.poll(displayedScale).toBeCloseTo(1, 2);

  await zoom.click();
  await expectFit();
  await dialog.getByRole('button', { name: '关闭' }).click();
  await expect(dialog).toBeHidden();
});
test('手机与平板不产生整页横向溢出', async ({ page }) => {
  for (const width of [320, 390, 768]) {
    await page.setViewportSize({ width, height: 850 });
    for (const path of ['/', article, '/archives/', '/tags/%E6%89%AB%E9%9B%B7/']) {
      await page.goto(path);
      expect(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth)).toBeTruthy();
    }
  }
});
test('禁用脚本仍可阅读并使用目录', async ({ browser }) => {
  const context = await browser.newContext({ javaScriptEnabled: false });
  const page = await context.newPage();
  await page.goto('http://127.0.0.1:4180' + article);
  await expect(page.locator('.prose img')).toHaveCount(5);
  await expect(page.locator('.prose h2').filter({ hasText: '淡游' })).toBeVisible();
  await expect(page.locator('.theme-toggle')).not.toBeVisible();
  await page.locator('.post-toc summary').click();
  await expect(page.locator('.post-toc').getByRole('link', { name: '淡游', exact: true })).toBeVisible();
  await context.close();
});
test('小屏触摸设备的导航可点击且不溢出', async ({ browser }) => {
  const context = await browser.newContext({ viewport: { width: 320, height: 800 }, isMobile: true, hasTouch: true });
  const page = await context.newPage();
  await page.goto('http://127.0.0.1:4180/');
  expect(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth)).toBeTruthy();
  await articleRow(page).getByRole('link', { name: '阅读全文' }).tap();
  await expect(page.locator('.post-header h1')).toHaveText('sub40历程');
  await context.close();
});

