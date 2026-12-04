import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { test } from 'node:test';
import vm from 'node:vm';

const source = fs.readFileSync(new URL('./render-shots.mjs', import.meta.url), 'utf8');
const declaration = source.match(/^function writeManifest\(touchedDirs\) \{[\s\S]*?^\}/m);
assert.ok(declaration, 'There must be a manifest producer');
const fillDeclaration = source.match(/^function fill\([\s\S]*?^\}/m);
assert.ok(fillDeclaration, 'Must have HTML filler');

test('single style generation preserves manifest records of other styles', () => {
  const stylesDir = path.resolve('test-styles');
  const cacheDir = path.resolve('test-cache');
  const renderDir = path.resolve('test-render');
  const meta = { key: 'landing', w: 1280, h: 900, bytes: 42 };
  let manifest = { styles: {
    minimalism: { '01-landing.png': meta, 'removed.png': meta },
    removed: { '01-landing.png': meta },
  } };
  const files = new Set([
    path.join(renderDir, 'landing.html'),
    path.join(stylesDir, '01-minimalism', 'shots', '01-landing.png'),
    path.join(stylesDir, '151-dark-dashboard', 'shots', '01-landing.png'),
  ]);
  const context = vm.createContext({
    path, fs: { existsSync: (file) => files.has(file) },
    HERE: renderDir, STYLES_DIR: stylesDir, CACHE_DIR: cacheDir,
    SCENES: [{ key: 'landing', file: '01-landing.png', tpl: 'landing.html', width: 1280, height: 900 }],
    allStyleDirs: () => ['01-minimalism', '151-dark-dashboard'],
    ownManifestEntries: () => ({ 'dark-dashboard': { '01-landing.png': meta } }),
    readManifest: () => structuredClone(manifest),
    writeManifestAtomic: (value) => { manifest = structuredClone(value); },
    acquireManifestLock: () => true,
    releaseManifestLock: () => {},
    console,
  });
  vm.runInContext(declaration[0], context);
  context.writeManifest(['151-dark-dashboard']);
  assert.deepEqual(manifest.styles.minimalism, { '01-landing.png': meta });
  assert.deepEqual(manifest.styles['dark-dashboard'], { '01-landing.png': meta });
  assert.equal(manifest.styles.removed, undefined);
});

function fillForTest() {
  const context = vm.createContext({
    DEFAULT_LAYOUT: { hero: 'split', nav: 'inline', density: 'balanced' },
    LAYOUT_DEFS: { sections: [] }, REFIT: false,
    FAMILY_OF: () => 'Test',
    partial: () => '', inlineTypeScale: () => '', applySectionPlan: (html) => html,
    icon: () => '', h1Lines: (value) => value,
  });
  vm.runInContext(fillDeclaration[0], context);
  return context.fill;
}

test('motif.css content is added to the public style block of the scene', () => {
  const fill = fillForTest();
  const fixture = fs.mkdtempSync(path.join(os.tmpdir(), 'render-motif-'));
  const motifFile = path.join(fixture, 'motif.css');
  fs.writeFileSync(motifFile, '.motif-ripple::before { content: ""; }');
  const motifCss = fs.readFileSync(motifFile, 'utf8');
  const html = fill('<!-- NAV --><!-- HERO --><style id="extra"></style>', 'demo', {
    motif: 'ripple', extraCss: '.base { color: var(--ink); }', scenes: { 'page': '.scene { display: block; }' },
  }, '999', {}, 'page', undefined, null, null, motifCss);
  assert.match(html, /\.base \{ color: var\(--ink\); \}[\s\S]*\.scene \{ display: block; \}[\s\S]*\.motif-ripple::before/);
  assert.equal((html.match(/<style>/g) ?? []).length, 1);
  fs.rmSync(fixture, { recursive: true, force: true });
});

test('imagery.art, imagery.photo takes priority over __PHOTO__ if present', () => {
  const fill = fillForTest();
  const fixture = fs.mkdtempSync(path.join(os.tmpdir(), 'render-art-'));
  const tokensFile = path.join(fixture, 'tokens.json');
  fs.writeFileSync(tokensFile, JSON.stringify({ imagery: { art: 'gen/demo.svg', photo: 'photo.jpg', treatment: { mode: 'plain', strength: 0 } } }));
  const imagery = JSON.parse(fs.readFileSync(tokensFile, 'utf8')).imagery;
  const html = fill('<!-- NAV --><!-- HERO --><style id="extra"></style>__PHOTO__', 'demo', {}, '999', {}, 'page', undefined, imagery);
  assert.match(html, /\.\.\/images\/gen\/demo\.svg/);
  assert.doesNotMatch(html, /\.\.\/images\/photo\.jpg/);
  fs.rmSync(fixture, { recursive: true, force: true });
});

test('failed capture removes a stale screenshot before returning the browser error', async () => {
  const declaration = source.match(/^async function captureFresh\(png, capture\) \{[\s\S]*?^\}/m);
  assert.ok(declaration, 'Capture must clear prior output before invoking the browser');
  const fixture = fs.mkdtempSync(path.join(os.tmpdir(), 'render-stale-'));
  const png = path.join(fixture, 'old.png');
  fs.writeFileSync(png, 'stale screenshot');
  const context = vm.createContext({ fs });
  vm.runInContext(declaration[0], context);
  await assert.rejects(context.captureFresh(png, async () => { throw new Error('browser failed'); }), /browser failed/);
  assert.equal(fs.existsSync(png), false);
  fs.rmSync(fixture, { recursive: true, force: true });
});

test('check mode fails when its baseline fixture is missing', () => {
  const fixtureDir = 'C:/Orca/style-lab-audit/scratch/L2';
  fs.mkdirSync(fixtureDir, { recursive: true });
  const baseline = path.join(fixtureDir, 'missing-visual-baseline.json');
  fs.rmSync(baseline, { force: true });
  const result = spawnSync(process.execPath, ['kit/render/phash.mjs', '--check'], {
    cwd: path.resolve('.'), env: { ...process.env, PHASH_BASELINE: baseline }, encoding: 'utf8',
  });
  assert.equal(result.status, 1, result.stdout + result.stderr);
  assert.match(result.stderr, /visual signature baseline missing/);
});

test('visual content assertion rejects blank, uniform, and mostly empty captures', () => {
  const phashSource = fs.readFileSync(new URL('./phash.mjs', import.meta.url), 'utf8');
  const declaration = phashSource.match(/^export function assertVisualContent\([\s\S]*?^\}/m);
  assert.ok(declaration, 'Signature comparison must have a separate content assertion');
  const context = vm.createContext({});
  vm.runInContext(declaration[0].replace(/^export /, ''), context);
  const image = (value = 240) => ({ width: 100, height: 100, channels: 3, pixels: Buffer.alloc(30_000, value) });
  assert.throws(() => context.assertVisualContent(image(), 'blank'), /blank or near-blank/);
  const uniform = image(80);
  assert.throws(() => context.assertVisualContent(uniform, 'uniform'), /blank or near-blank/);
  const mostlyEmpty = image();
  for (let y = 0; y < 5; y++) for (let x = 0; x < 5; x++) {
    const i = (y * mostlyEmpty.width + x) * mostlyEmpty.channels;
    mostlyEmpty.pixels.fill(0, i, i + 3);
  }
  assert.throws(() => context.assertVisualContent(mostlyEmpty, 'mostly empty'), /blank or near-blank/);
});

test('measurement detects unlisted bottom clipping and overflow-hidden ancestor clipping', async () => {
  const match = source.match(/^const MEASURE_EXPR = `([\s\S]*?)`;$/m);
  assert.ok(match, 'Measurement expression must remain available for fixture coverage');
  const fit = source.match(/^const FIT_BODY = `([\s\S]*?)`;$/m);
  assert.ok(fit, 'Fit stage must remain available for measurement');
  const clippedElement = (top, bottom, parent = null) => ({
    childElementCount: 0, textContent: '', parentElement: parent,
    getBoundingClientRect: () => ({ top, bottom, left: 0, right: 10, width: 10, height: bottom - top }),
  });
  const hiddenAncestor = clippedElement(20, 40);
  hiddenAncestor.parentElement = null;
  const overflowChild = clippedElement(35, 60, hiddenAncestor);
  const viewportChild = clippedElement(90, 120);
  const elements = [overflowChild, viewportChild];
  const doc = {
    documentElement: { clientHeight: 100, scrollHeight: 100, clientWidth: 100, scrollWidth: 100 },
    body: { dataset: { fit: '0', fitLocked: 'true' } },
    querySelectorAll: (selector) => selector === 'body *' ? elements : [],
    querySelector: () => null,
  };
  const expression = match[1].replace('${FIT_BODY}', fit[1]);
  const result = await vm.runInNewContext(expression, {
    document: doc,
    getComputedStyle: (el) => el === hiddenAncestor ? { overflowY: 'hidden', fontSize: '12px', paddingLeft: '0px', position: 'static' } : { overflowY: 'visible', fontSize: '12px', paddingLeft: '0px', position: 'static' },
    setTimeout,
  });
  assert.equal(result.clipped, 2);
});
