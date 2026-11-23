// Launches the built app, drives the main flows and saves screenshots.
// Usage: npm run build && node tests/e2e/app.e2e.mjs <fixturesDir> <screenshotDir>
import { _electron as electron } from 'playwright';
import { mkdirSync, mkdtempSync, readdirSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';

const [fixtures, shots] = process.argv.slice(2).map((p) => resolve(p));
mkdirSync(shots, { recursive: true });
const userData = mkdtempSync(join(tmpdir(), 'alchemizer-e2e-'));
const outDir = join(userData, 'out');
// ALCHEMIZER_APP_EXE=path/to/packaged.exe tests the installed/packaged app instead of the dev build.
const exe = process.env.ALCHEMIZER_APP_EXE;
// Reuse a downloaded voice model when there is one (ALCHEMIZER_TEST_TTS runs leave it in tests/.tmp/models).
const models = resolve('tests/.tmp/models');
const app = await electron.launch({ ...(exe ? { executablePath: exe, args: [] } : { args: ['.'] }), env: { ...process.env, ALCHEMIZER_E2E: '1', ALCHEMIZER_USER_DATA: userData, ALCHEMIZER_SPEECH_MODELS: models } });
const page = await app.firstWindow();
const logs = [];
page.on('console', (m) => logs.push(`${m.type()}: ${m.text()}`));
page.on('pageerror', (e) => logs.push(`pageerror: ${e.message}`));
await page.setViewportSize({ width: 1320, height: 820 });
await page.waitForSelector('text=Drop files or folders here', { timeout: 30000 });
await page.evaluate((dir) => window.alchemizer.saveSettings({ outputDir: dir }).then((s) => window.__ucTest.store.set({ settings: s })), outDir);
await page.screenshot({ path: join(shots, '1-dashboard.png') });

const files = readdirSync(fixtures).map((f) => join(fixtures, f));
await page.evaluate((f) => window.__ucTest.addPaths(f), files);
await page.waitForSelector('table.files tbody tr');
// Pick the first audio row and set it to FLAC; first doc row to PDF.
await page.evaluate(() => {
  const s = window.__ucTest.store;
  const pick = { audio: 'flac', image: 'webp', document: 'pdf', video: 'webm' };
  s.set({ files: s.get().files.map((f) => ({ ...f, target: f.name === 'Short story.md' ? 'm4b' : f.availableOutputs.includes(pick[f.category]) ? pick[f.category] : f.availableOutputs[0] })) });
  const docx = s.get().files.find((f) => f.format === 'docx') ?? s.get().files[0];
  s.set({ selected: docx.path });
});
await page.waitForTimeout(1200);
await page.screenshot({ path: join(shots, '2-batch.png') });

const mp3 = await page.evaluate(() => window.__ucTest.store.get().files.find((f) => f.format === 'mp3')?.path);
if (mp3) {
  await page.evaluate((p) => window.__ucTest.store.set({ selected: p }), mp3);
  await page.waitForTimeout(1200);
  await page.screenshot({ path: join(shots, '3-audio-inspector.png') });
}

const mp4 = await page.evaluate(() => window.__ucTest.store.get().files.find((f) => f.format === 'mp4')?.path);
if (mp4) {
  await page.evaluate((p) => {
    const s = window.__ucTest.store;
    s.set({ selected: p, options: { ...s.get().options, video: { ...s.get().options.video, height: 480 } } });
  }, mp4);
  await page.waitForTimeout(1500);
  await page.screenshot({ path: join(shots, '3b-video-inspector.png') });
  await page.evaluate(() => document.querySelector('.inspector')?.scrollTo(0, 420));
  await page.screenshot({ path: join(shots, '3c-video-options.png') });
}

const story = await page.evaluate(() => window.__ucTest.store.get().files.find((f) => f.name === 'Short story.md')?.path);
if (story) {
  await page.evaluate((p) => window.__ucTest.store.set({ selected: p }), story);
  await page.waitForTimeout(1200);
  // Play a sample: exercises the speech utility process inside Electron.
  const sample = page.getByRole('button', { name: /Play a sample/ });
  await sample.scrollIntoViewIfNeeded();
  await sample.click();
  for (let i = 0; i < 300 && !(await sample.isEnabled()); i++) await page.waitForTimeout(200);
  await page.evaluate(() => document.querySelector('.inspector')?.scrollTo(0, 0));
  await page.screenshot({ path: join(shots, '3d-read-aloud.png') });
  await page.evaluate(() => document.querySelector('.inspector')?.scrollTo(0, 10000));
  await page.screenshot({ path: join(shots, '3e-voice-options.png') });
}

await page.getByRole('button', { name: /^Convert \d+ files?$/ }).click();
// Poll with evaluate(): the app's CSP forbids eval, which waitForFunction relies on.
for (let i = 0; i < 600; i++) {
  const done = await page.evaluate(() => {
    const j = window.__ucTest.store.get().jobs;
    return j.length > 0 && j.every((x) => ['completed', 'failed', 'cancelled'].includes(x.status));
  });
  if (done) break;
  await page.waitForTimeout(200);
}
await page.getByRole('button', { name: 'Jobs' }).click();
const first = page.locator('.job').first();
await first.click();
await page.waitForTimeout(500);
await page.screenshot({ path: join(shots, '4-jobs.png') });
const summary = await page.evaluate(() => window.__ucTest.store.get().jobs.map((j) => ({ title: j.title, status: j.status, error: j.error?.message, outputs: j.outputs.length, route: j.route })));
await page.getByRole('button', { name: 'Formats' }).click();
await page.screenshot({ path: join(shots, '5-formats.png') });
await page.getByRole('button', { name: 'PDF tools' }).click();
await page.screenshot({ path: join(shots, '6-pdf-tools.png') });
await page.emulateMedia({ colorScheme: 'dark' });
await page.getByRole('button', { name: 'Convert' }).first().click();
await page.screenshot({ path: join(shots, '7-dashboard-dark.png') });
console.log(JSON.stringify({ summary, logs: logs.filter((l) => !l.startsWith('debug')) }, null, 2));
await app.close();
