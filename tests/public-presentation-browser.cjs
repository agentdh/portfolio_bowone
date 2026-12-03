/* eslint-disable @typescript-eslint/no-require-imports -- standalone CommonJS test runner */
const assert = require('node:assert/strict');
const { createRequire } = require('node:module');
const path = require('node:path');

const dependencyRoot = process.env.BOWONE_PLAYWRIGHT_ROOT;
const { chromium } = (dependencyRoot ? createRequire(path.resolve(dependencyRoot, 'package.json')) : require)('playwright');
const base = new URL(process.env.BOWONE_BASE_URL || 'http://127.0.0.1:3000/');
const loopback = /^(127\.0\.0\.1|localhost)$/.test(base.hostname);
const works = '[data-page="works"]:not([hidden])';
const sharedSnapshot = 'https://raw.githubusercontent.com/agentdh/portfolio/main/portfolio.json';

async function surfaced(scope, expected) {
  const actual = await scope.locator('html').getAttribute('data-bowone-surface');
  assert.equal(actual, expected, `The ${expected} surface must be explicitly assigned before the gallery mounts`);
}

async function closeOpenedViewer(scope) {
  await scope.locator('#viewer[open] #viewer-close').waitFor();
  await scope.locator('#viewer-close').click();
  await scope.locator('#viewer[open]').waitFor({ state: 'hidden' });
}

async function openViewer(scope, button) {
  await button.click();
  await closeOpenedViewer(scope);
}

async function clickAtCenter(page, target, touch = false) {
  await target.scrollIntoViewIfNeeded();
  const box = await target.boundingBox();
  assert.ok(box, 'The visible caption is a usable point on the card');
  const [x, y] = [box.x + box.width / 2, box.y + box.height / 2];
  if (touch) await page.touchscreen.tap(x, y);
  else await page.mouse.click(x, y);
}

async function pose(visual) {
  return visual.evaluate(el => {
    const transform = getComputedStyle(el).transform;
    const matrix = new DOMMatrixReadOnly(transform === 'none' ? undefined : transform);
    return { pitch: matrix.m23, yaw: matrix.m13, width: el.getBoundingClientRect().width };
  });
}

async function visiblePose(visual, sign = null) {
  await visual.evaluate(async (el, sign) => {
    const start = performance.now();
    while (performance.now() - start < 2300) {
      const transform = getComputedStyle(el).transform;
      const matrix = new DOMMatrixReadOnly(transform === 'none' ? undefined : transform);
      const pitch = sign ? matrix.m23 * sign.pitch : Math.abs(matrix.m23);
      const yaw = sign ? matrix.m13 * sign.yaw : Math.abs(matrix.m13);
      if (pitch > .025 && yaw > .025) return;
      await new Promise(requestAnimationFrame);
    }
    throw new Error('The whole card should turn toward the pointer in both axes');
  }, sign);
  await visual.evaluate(el => Promise.allSettled(el.getAnimations().map(animation => animation.finished)));
  return pose(visual);
}

async function cardLight(media, active = false) {
  return media.evaluate(async (el, active) => {
    const start = performance.now();
    while (true) {
      const pseudo = getComputedStyle(el, '::after');
      const exists = !['none', 'normal'].includes(pseudo.content);
      const opacity = exists ? Number(pseudo.opacity) : 0;
      if (!exists || (active ? opacity > .05 : opacity < .01) || performance.now() - start >= 1000) {
        const shift = new DOMMatrixReadOnly(pseudo.transform === 'none' ? undefined : pseudo.transform);
        return { exists, opacity, x: shift.m41, y: shift.m42, background: pseudo.backgroundImage, pointerEvents: pseudo.pointerEvents };
      }
      await new Promise(requestAnimationFrame);
    }
  }, active);
}

async function checkFeatured(page) {
  await page.locator('[data-nav="home"]').click();
  const feature = page.locator('[data-page="home"]:not([hidden]) .feature-card').first();
  for (const selector of ['.feature-meta h3', '.feature-meta p']) {
    await clickAtCenter(page, feature.locator(selector));
    await closeOpenedViewer(page);
  }
  const category = feature.locator('.feature-meta a');
  const href = await category.getAttribute('href');
  assert.ok(href?.startsWith('#portfolio/'), 'A featured work has a separate category destination');
  await category.click();
  await page.waitForURL(new URL(href, base).href);
  await page.locator(works).waitFor();
  assert.equal(await page.locator('#viewer[open]').count(), 0, 'The featured category link still navigates rather than opening the viewer');
}

async function checkPublic(browser, viewport, { reduced = false, touch = false } = {}) {
  const page = await browser.newPage({ viewport, reducedMotion: reduced ? 'reduce' : 'no-preference', isMobile: touch, hasTouch: touch });
  try {
    // Exercise the actual gallery against its tested built-in snapshot. A late
    // sync from GitHub otherwise replaces the card midway through test input.
    await page.route(sharedSnapshot, route => route.abort());
    await page.goto(new URL('#portfolio', base).href, { waitUntil: 'domcontentloaded' });
    await surfaced(page, 'public');
    const card = page.locator(`${works} .work-card`).first();
    await card.waitFor();
    assert.equal(await page.locator(`${works} .work-card .image-open`).count(), 0, 'Public archive cards must not show a separate open arrow');
    const visual = card.locator(':scope > .work-card-surface');
    const media = visual.locator('.work-media');
    const button = card.locator(':scope > button.work-card-trigger');
    await button.waitFor();
    assert.ok((await button.getAttribute('aria-label'))?.trim(), 'The full-card button has an accessible label');
    const overflow = await page.locator('html').evaluate(el => el.scrollWidth - el.clientWidth);
    assert.ok(overflow <= 2, `The ${viewport.width}px gallery must not overflow horizontally`);
    if (touch) assert.equal((await cardLight(media)).exists, false, 'Touch gallery does not create a pointer-only highlight');
    if (!touch) {
      await button.scrollIntoViewIfNeeded();
      await card.evaluate(async el => {
        await new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(resolve)));
        await Promise.allSettled(el.getAnimations().map(animation => animation.finished));
      });
      const slotRect = el => [el.offsetLeft, el.offsetTop, el.offsetWidth, el.offsetHeight];
      const initialSlot = await card.evaluate(slotRect);
      if (reduced) {
        await button.hover();
        const settled = await visual.evaluate(el => {
          const transform = getComputedStyle(el).transform;
          return { atRest: transform === 'none' || new DOMMatrixReadOnly(transform).isIdentity, animations: el.getAnimations({ subtree: true }).length };
        });
        assert.ok(settled.atRest, 'Reduced motion keeps the inner card surface at rest');
        assert.equal(settled.animations, 0, 'Reduced motion does not run a card entrance or hover animation');
        assert.equal((await cardLight(media)).exists, false, 'Reduced motion does not show moving hover lighting');
      } else {
        const slot = await button.boundingBox();
        const rest = await pose(visual);
        assert.ok(slot && rest.width > 0, 'Capture the original slot and visual width before hovering');
        assert.equal((await cardLight(media)).opacity, 0, 'The card is unlit before hover');
        await page.mouse.move(slot.x + slot.width * .23, slot.y + slot.height * .23);
        const first = await visiblePose(visual);
        const firstLight = await cardLight(media, true);
        assert.ok(firstLight.opacity > .05 && firstLight.background.includes('radial-gradient('), 'Hover makes a soft light visible on the work image');
        assert.equal(firstLight.pointerEvents, 'none', 'The light itself is decorative and cannot intercept the card button');
        await page.mouse.move(slot.x + slot.width * .77, slot.y + slot.height * .77);
        const opposite = await visiblePose(visual, { pitch: -Math.sign(first.pitch), yaw: -Math.sign(first.yaw) });
        const oppositeLight = await cardLight(media, true);
        assert.ok(oppositeLight.opacity > .05 && oppositeLight.x - firstLight.x > 2 && oppositeLight.y - firstLight.y > 2,
          'Moving diagonally across the stable card slot also moves the visible light on both axes');
        assert.ok(first.pitch * opposite.pitch < 0 && first.yaw * opposite.yaw < 0, 'The opposite pointer corner reverses both tilt axes');
        assert.ok(Math.max(first.width, opposite.width) / rest.width >= 1.17, `The whole card should visibly enlarge (${(opposite.width / rest.width).toFixed(2)}×)`);
        const hoveredSlot = await card.evaluate(slotRect);
        assert.deepEqual(hoveredSlot, initialSlot, 'Only the visible card face moves; the gallery layout stays still');
        const neighbor = page.locator(`${works} .work-card`).nth(1).locator('.work-card-trigger');
        const nextSlot = await neighbor.boundingBox();
        const face = await visual.boundingBox();
        const x = Math.min(face.x + face.width, nextSlot.x + nextSlot.width), y = Math.min(face.y + face.height, nextSlot.y + nextSlot.height);
        const left = Math.max(face.x, nextSlot.x), top = Math.max(face.y, nextSlot.y);
        assert.ok(x - left > 1 && y - top > 1, 'The raised visual face overlaps the adjacent card enough to exercise hit testing');
        assert.ok(await neighbor.evaluate((el, point) => el.contains(document.elementFromPoint(point.x, point.y)), { x: (x + left) / 2, y: (y + top) / 2 }),
          'The tilted visual layer must not intercept clicks in the neighboring card slot');
        assert.equal((await cardLight(page.locator(`${works} .work-card`).nth(1).locator('.work-media'))).opacity, 0,
          'The pointer only lights the card being hovered');
        await page.mouse.move(4, 4);
        await visual.evaluate(el => Promise.allSettled(el.getAnimations().map(animation => animation.finished)));
        assert.ok((await cardLight(media)).opacity < .01, 'The hover light disappears when the pointer leaves');
      }
    }
    await clickAtCenter(page, visual.locator('.work-info'), touch);
    await closeOpenedViewer(page);
    if (!touch && !reduced) {
      await button.focus();
      await page.keyboard.press('Enter');
      await closeOpenedViewer(page);
      await checkFeatured(page);
    }
    console.log(`PASS public ${viewport.width}px (${touch ? 'touch' : reduced ? 'reduced motion' : 'pointer'})`);
  } finally { await page.close(); }
}

async function checkEditor(browser) {
  const context = await browser.newContext({ viewport: { width: 1440, height: 900 }, reducedMotion: 'no-preference' });
  try {
    // Use only a loopback mock parent and real app components. No token, OTP,
    // production OP hostname, GitHub write, or persistence endpoint is involved.
    const writeRequests = [];
    await context.route('**/*', route => {
      const method = route.request().method();
      if (['GET', 'HEAD', 'OPTIONS'].includes(method)) return route.continue();
      writeRequests.push(method);
      return route.abort();
    });
    await context.addInitScript(() => {
      window.bowoneTestEffects = [];
      const watch = (kind, el) => {
        if (el instanceof Element && el.closest('[data-page], #viewer')) window.bowoneTestEffects.push(kind);
      };
      const animate = Element.prototype.animate;
      Element.prototype.animate = function (...args) { watch('WAAPI', this); return animate.apply(this, args); };
      document.addEventListener('animationstart', event => watch('CSS animation', event.target), true);
      document.addEventListener('transitionrun', event => watch('CSS transition', event.target), true);
    });
    const page = await context.newPage();
    await page.route(sharedSnapshot, route => route.abort());
    const host = new URL('/__bowone-read-only-test-host', base);
    const editorUrl = new URL(base);
    editorUrl.searchParams.set('op', '1');
    editorUrl.hash = 'portfolio';
    const bundled = require('../src/data/portfolio.json');
    const card = bundled.portfolio['thumbnail-ld'][0];
    const fixture = JSON.stringify({ profile: bundled.profile, portfolio: { 'thumbnail-ld': [{ ...card, opId: 'read-only-presentation-card' }] } }).replaceAll('<', '\\u003c');
    await page.route(host.href, route => route.fulfill({
      contentType: 'text/html; charset=utf-8',
      body: `<!doctype html><meta charset="utf-8"><style>body{margin:0} iframe{width:100vw;height:100vh;border:0}</style>
        <iframe id="editor-frame" title="Read-only local editor fixture"></iframe><script>
        const frame = document.querySelector('iframe');
        window.addEventListener('message', event => {
          if (event.source !== frame.contentWindow || event.origin !== location.origin || event.data?.channel !== 'bowone-op:v1' || event.data.type !== 'ready') return;
          frame.contentWindow.postMessage({channel:'bowone-op:v1',type:'state',admin:true,ready:true,catalog:${fixture},catalogRevision:'fixture-only'}, location.origin);
        });
        frame.src = ${JSON.stringify(editorUrl.href)};
        </script>`,
    }));
    await page.goto(host.href, { waitUntil: 'domcontentloaded' });
    const frame = page.frameLocator('#editor-frame');
    await frame.locator('#main').waitFor({ state: 'attached' });
    await surfaced(frame, 'editor');
    await frame.locator('.bowone-op-bar').getByRole('button', { name: '로그아웃', exact: true }).waitFor();
    const editorCard = frame.locator(`${works} .work-card[data-op-card="read-only-presentation-card"]`);
    const button = editorCard.locator(':scope > .work-media');
    await button.waitFor();
    assert.equal(await editorCard.locator('.work-card-surface').count(), 0, 'The authenticated editor preserves its existing flat hit target');
    await button.hover();
    assert.equal((await cardLight(button)).exists, false, 'OP cards never create public hover lighting');
    await openViewer(frame, button);
    await frame.locator('[data-nav="commissions"]').click();
    await frame.locator('#price-tabs [role="tab"][aria-selected="true"]').waitFor();
    const controls = frame.locator('#price-panels [role="tabpanel"]:not([hidden]) .quote-box');
    await controls.getByRole('heading', { name: '견적 계산기' }).waitFor();
    assert.ok(await controls.locator('select, button').count() > 0, 'The embedded quote controls remain available');
    const effects = await frame.locator('html').evaluate(el => ({
      observed: window.bowoneTestEffects,
      live: el.getAnimations({ subtree: true }).filter(animation => animation.playState === 'running').length,
    }));
    assert.deepEqual(effects, { observed: [], live: 0 }, 'Loading, opening a card and navigating to quote controls in OP must not run CSS or WAAPI motion');
    assert.deepEqual(writeRequests, [], 'The read-only editor fixture never issues a write');
    console.log('PASS local authenticated OP fixture, unchanged flat cards and quote controls, no presentation motion');
  } finally { await context.close(); }
}

async function main() {
  const browser = await chromium.launch({ channel: process.env.BOWONE_BROWSER_CHANNEL || 'msedge' });
  try {
    await checkPublic(browser, { width: 1440, height: 900 });
    await checkPublic(browser, { width: 390, height: 830 }, { touch: true });
    await checkPublic(browser, { width: 1440, height: 900 }, { reduced: true });
    if (loopback) await checkEditor(browser);
    else console.log('OP fixture not run outside a loopback server (set BOWONE_BASE_URL for the local build).');
  } finally { await browser.close(); }
}

main().catch(error => { console.error(error); process.exitCode = 1; });
