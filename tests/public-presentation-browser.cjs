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

async function openViewer(scope, button, touch = false) {
  if (touch) await button.tap();
  else await button.click();
  await scope.locator('#viewer[open] #viewer-close').waitFor();
  await scope.locator('#viewer-close').click();
  await scope.locator('#viewer[open]').waitFor({ state: 'hidden' });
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
    const visual = card.locator(':scope > .work-card-surface');
    const button = visual.locator('.work-media');
    await button.waitFor();
    const overflow = await page.locator('html').evaluate(el => el.scrollWidth - el.clientWidth);
    assert.ok(overflow <= 2, `The ${viewport.width}px gallery must not overflow horizontally`);
    if (!touch) {
      // The shared catalog refresh can replace cards while a scroll is pending.
      await page.locator('#work-sections').evaluate(el => el.querySelector('.work-card')?.scrollIntoView({ block: 'nearest' }));
      await card.evaluate(async el => {
        await new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(resolve)));
        await Promise.allSettled(el.getAnimations().map(animation => animation.finished));
      });
      const slotRect = el => [el.offsetLeft, el.offsetTop, el.offsetWidth, el.offsetHeight];
      const initialSlot = await card.evaluate(slotRect);
      await button.hover();
      if (reduced) {
        const settled = await visual.evaluate(el => {
          const transform = getComputedStyle(el).transform;
          return { atRest: transform === 'none' || new DOMMatrixReadOnly(transform).isIdentity, animations: el.getAnimations({ subtree: true }).length };
        });
        assert.ok(settled.atRest, 'Reduced motion keeps the inner card surface at rest');
        assert.equal(settled.animations, 0, 'Reduced motion does not run a card entrance or hover animation');
      } else {
        await page.waitForFunction(selector => {
          const el = document.querySelector(selector);
          if (!el) return false;
          const value = getComputedStyle(el).transform;
          return value !== 'none' && !new DOMMatrixReadOnly(value).isIdentity;
        }, `${works} .work-card:hover > .work-card-surface`, { timeout: 2200 });
        const hoveredSlot = await card.evaluate(slotRect);
        assert.deepEqual(hoveredSlot, initialSlot, 'Only the visible card face moves; the gallery layout stays still');
        const iconContrast = await button.locator('.image-open').evaluate(async el => {
          await Promise.allSettled(el.getAnimations().map(animation => animation.finished));
          const { color, backgroundColor } = getComputedStyle(el);
          const luminance = css => css.match(/[\d.]+/g).slice(0, 3).map(Number).reduce((sum, value, index) => {
            const s = value / 255;
            return sum + (s <= .04045 ? s / 12.92 : ((s + .055) / 1.055) ** 2.4) * [.2126, .7152, .0722][index];
          }, 0);
          const lum = [luminance(color), luminance(backgroundColor)];
          return (Math.max(...lum) + .05) / (Math.min(...lum) + .05);
        });
        assert.ok(iconContrast >= 3, `The hovered open-work icon must remain legible (${iconContrast.toFixed(2)}:1)`);
      }
    }
    await openViewer(page, button, touch);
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
