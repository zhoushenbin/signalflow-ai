import { spawn, type ChildProcess } from 'node:child_process';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import {
  chromium,
  type Browser,
  type BrowserContext,
  type CDPSession,
  type Page,
} from '@playwright/test';

const BASE_URL = 'http://127.0.0.1:3101';
const HEALTH_URL = `${BASE_URL}/api/health`;
const QA_DIR = path.resolve(process.cwd(), 'artifacts/ui-shots/signalflow-mvp');
const MEDIA_DIR = path.resolve(process.cwd(), 'portfolio-media');

interface CaptureRoute {
  key: string;
  route: string;
  rootTestId: string;
  waitForCharts?: boolean;
}

const DESKTOP_ROUTES: readonly CaptureRoute[] = [
  { key: 'overview', route: '/', rootTestId: 'page-overview', waitForCharts: true },
  { key: 'monitors', route: '/monitors', rootTestId: 'page-monitors' },
  { key: 'competitors', route: '/competitors', rootTestId: 'page-competitors', waitForCharts: true },
  { key: 'triage', route: '/triage', rootTestId: 'page-triage' },
  { key: 'pipeline', route: '/pipeline', rootTestId: 'page-pipeline' },
  { key: 'workspace', route: '/workspace', rootTestId: 'page-workspace' },
];

const MOBILE_ROUTES: readonly CaptureRoute[] = [
  { key: 'overview', route: '/', rootTestId: 'page-overview', waitForCharts: true },
  { key: 'triage', route: '/triage', rootTestId: 'page-triage' },
  { key: 'pipeline', route: '/pipeline', rootTestId: 'page-pipeline' },
];

async function isServerHealthy(): Promise<boolean> {
  try {
    const res = await fetch(HEALTH_URL, { signal: AbortSignal.timeout(2_000) });
    return res.ok;
  } catch {
    return false;
  }
}

async function waitForServer(timeoutMs = 60_000): Promise<void> {
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    if (await isServerHealthy()) {
      return;
    }
    await new Promise((r) => setTimeout(r, 300));
  }
  throw new Error(`Timed out waiting for Next.js server at ${HEALTH_URL}`);
}

function startServer(): ChildProcess {
  const child = spawn('npm', ['run', 'start'], {
    cwd: process.cwd(),
    detached: process.platform !== 'win32',
    env: {
      ...process.env,
      PORT: '3101',
      HOSTNAME: '127.0.0.1',
      STORAGE_DRIVER: 'memory',
    },
    stdio: ['ignore', 'pipe', 'pipe'],
  });
  child.stdout?.on('data', (chunk: Buffer) => {
    const text = chunk.toString('utf8').trim();
    if (text) process.stdout.write(`[server] ${text}\n`);
  });
  child.stderr?.on('data', (chunk: Buffer) => {
    const text = chunk.toString('utf8').trim();
    if (text) process.stderr.write(`[server] ${text}\n`);
  });
  return child;
}

function signalProcessGroup(child: ChildProcess, signal: NodeJS.Signals): void {
  try {
    if (process.platform !== 'win32' && typeof child.pid === 'number') {
      process.kill(-child.pid, signal);
    } else {
      child.kill(signal);
    }
  } catch (err) {
    if ((err as NodeJS.ErrnoException).code !== 'ESRCH') {
      throw err;
    }
  }
}

async function stopServer(child: ChildProcess | null): Promise<void> {
  if (!child || child.exitCode !== null) return;
  signalProcessGroup(child, 'SIGTERM');
  await new Promise<void>((resolve) => {
    const timer = setTimeout(() => {
      if (child.exitCode === null) {
        signalProcessGroup(child, 'SIGKILL');
      }
      resolve();
    }, 5_000);
    child.once('exit', () => {
      clearTimeout(timer);
      resolve();
    });
  });
}

async function launchBrowser(): Promise<Browser> {
  const preferredChannel = process.env.PLAYWRIGHT_CHROME_CHANNEL?.trim();
  if (preferredChannel) {
    return chromium.launch({ headless: true, channel: preferredChannel });
  }
  try {
    return await chromium.launch({ headless: true });
  } catch (err) {
    console.warn(
      `[media] Default Playwright Chromium unavailable (${(err as Error).message.split('\n')[0]}). Falling back to channel="chrome".`,
    );
    return chromium.launch({ headless: true, channel: 'chrome' });
  }
}

async function setTheme(page: Page, target: 'light' | 'dark'): Promise<void> {
  const isDark = await page.evaluate(() =>
    document.documentElement.classList.contains('dark'),
  );
  const wantsDark = target === 'dark';
  if (isDark !== wantsDark) {
    const desktopToggle = page.getByTestId('theme-toggle');
    const toggle = (await desktopToggle.isVisible())
      ? desktopToggle
      : page.getByTestId('mobile-theme-toggle');
    await toggle.waitFor({ state: 'visible', timeout: 10_000 });
    await toggle.click();
    await page.waitForFunction(
      (expected) => document.documentElement.classList.contains('dark') === expected,
      wantsDark,
      { timeout: 10_000 },
    );
  }
  await page.waitForTimeout(300);
}

async function waitForPageReady(page: Page, spec: CaptureRoute): Promise<void> {
  await page.getByTestId(spec.rootTestId).waitFor({ state: 'visible', timeout: 20_000 });
  await page.waitForLoadState('networkidle');
  await page.evaluate(() => document.fonts.ready);
  if (spec.waitForCharts) {
    await page.waitForFunction(
      () => {
        const svgs = Array.from(document.querySelectorAll('.recharts-wrapper svg'));
        return (
          svgs.length > 0 &&
          svgs.every((el) => {
            const rect = el.getBoundingClientRect();
            return rect.width > 0 && rect.height > 0;
          })
        );
      },
      undefined,
      { timeout: 15_000 },
    );
  }
  await page.waitForTimeout(450);
}

async function selectTriagedSignal(page: Page): Promise<void> {
  const triagedItem = page
    .getByTestId('signal-list')
    .locator('[data-testid^="signal-item-"]')
    .filter({ hasNotText: 'Untriaged' })
    .first();
  if ((await triagedItem.count()) > 0) {
    await triagedItem.click();
  } else {
    const first = page
      .getByTestId('signal-list')
      .locator('[data-testid^="signal-item-"]')
      .first();
    await first.click();
  }
  await page.getByTestId('triage-intent-score').waitFor({ state: 'visible', timeout: 15_000 });
  await page.waitForTimeout(350);
}

async function captureQaSet(
  browser: Browser,
  viewport: { width: number; height: number },
  prefix: 'desktop' | 'mobile',
  routes: readonly CaptureRoute[],
): Promise<string[]> {
  const captured: string[] = [];
  const context: BrowserContext = await browser.newContext({
    viewport,
    deviceScaleFactor: 1,
    colorScheme: 'light',
  });
  try {
    const page = await context.newPage();
    await page.goto(`${BASE_URL}/`, { waitUntil: 'domcontentloaded' });
    await waitForPageReady(page, DESKTOP_ROUTES[0]!);

    for (const theme of ['light', 'dark'] as const) {
      await setTheme(page, theme);
      for (const spec of routes) {
        await page.goto(`${BASE_URL}${spec.route}`, { waitUntil: 'domcontentloaded' });
        await waitForPageReady(page, spec);
        // Re-assert theme after navigation in case client hydration settled late
        await setTheme(page, theme);
        if (spec.key === 'triage') {
          await selectTriagedSignal(page);
        }
        const filename = `${prefix}-${spec.key}-${theme}.png`;
        const outPath = path.join(QA_DIR, filename);
        await page.screenshot({ path: outPath, fullPage: false });
        captured.push(filename);
        console.log(`[media] Saved QA shot: ${filename}`);
      }
    }
  } finally {
    await context.close();
  }
  return captured;
}

async function capturePortfolioCovers(browser: Browser): Promise<void> {
  const context: BrowserContext = await browser.newContext({
    viewport: { width: 1440, height: 900 },
    deviceScaleFactor: 2,
    colorScheme: 'light',
  });
  try {
    const page = await context.newPage();

    // 1. Light hero cover: Overview (2880x1800)
    await page.goto(`${BASE_URL}/`, { waitUntil: 'domcontentloaded' });
    await waitForPageReady(page, DESKTOP_ROUTES[0]!);
    await setTheme(page, 'light');
    await page.screenshot({
      path: path.join(MEDIA_DIR, 'card4-cover-light.png'),
      fullPage: false,
    });
    console.log('[media] Saved portfolio cover: card4-cover-light.png (2880x1800)');

    // 2. Dark hero cover: AI Lead Triage with completed score + HITL panel (2880x1800)
    await page.goto(`${BASE_URL}/triage`, { waitUntil: 'domcontentloaded' });
    await waitForPageReady(page, DESKTOP_ROUTES[3]!);
    await setTheme(page, 'dark');
    await selectTriagedSignal(page);
    await page.screenshot({
      path: path.join(MEDIA_DIR, 'card4-cover-dark.png'),
      fullPage: false,
    });
    console.log('[media] Saved portfolio cover: card4-cover-dark.png (2880x1800)');

    // 3. Architecture/QA/Credits spotlight: Credits & Workspace (2880x1800)
    await page.goto(`${BASE_URL}/workspace`, { waitUntil: 'domcontentloaded' });
    await waitForPageReady(page, DESKTOP_ROUTES[5]!);
    await setTheme(page, 'light');
    await page.screenshot({
      path: path.join(MEDIA_DIR, 'card4-architecture-qa.png'),
      fullPage: false,
    });
    console.log('[media] Saved portfolio cover: card4-architecture-qa.png (2880x1800)');
  } finally {
    await context.close();
  }
}

async function transcodeToMp4(inputWebm: string, outputMp4: string): Promise<void> {
  await new Promise<void>((resolve, reject) => {
    const proc = spawn(
      'ffmpeg',
      [
        '-y',
        '-i',
        inputWebm,
        '-c:v',
        'libx264',
        '-pix_fmt',
        'yuv420p',
        '-crf',
        '22',
        '-movflags',
        '+faststart',
        '-an',
        outputMp4,
      ],
      { stdio: ['ignore', 'ignore', 'pipe'] },
    );
    let stderr = '';
    proc.stderr?.on('data', (chunk: Buffer) => {
      stderr += chunk.toString('utf8');
    });
    proc.on('error', reject);
    proc.on('exit', (code) => {
      if (code === 0) {
        resolve();
      } else {
        reject(new Error(`ffmpeg exited with code ${code}: ${stderr.slice(-600)}`));
      }
    });
  });
}

async function runDemoWalkthrough(page: Page): Promise<void> {
  // Scene 1: Overview (Light)
  await page.goto(`${BASE_URL}/`, { waitUntil: 'domcontentloaded' });
  await waitForPageReady(page, DESKTOP_ROUTES[0]!);
  await page.waitForTimeout(1_400);
  await page.evaluate(() => window.scrollTo({ top: 320, behavior: 'smooth' }));
  await page.waitForTimeout(900);
  await page.evaluate(() => window.scrollTo({ top: 0, behavior: 'smooth' }));
  await page.waitForTimeout(400);

  // Scene 2: Monitors & Jobs
  await page.getByTestId('nav-link-monitors').click();
  await waitForPageReady(page, DESKTOP_ROUTES[1]!);
  await page.waitForTimeout(1_000);
  await page.evaluate(() => window.scrollTo({ top: 420, behavior: 'smooth' }));
  await page.waitForTimeout(900);

  // Scene 3: Competitor Radar
  await page.getByTestId('nav-link-competitors').click();
  await waitForPageReady(page, DESKTOP_ROUTES[2]!);
  await page.waitForTimeout(1_300);

  // Scene 4: AI Lead Triage (live Zero-Key SSE streaming)
  await page.getByTestId('nav-link-triage').click();
  await waitForPageReady(page, DESKTOP_ROUTES[3]!);
  const untriaged = page
    .getByTestId('signal-list')
    .locator('[data-testid^="signal-item-"]')
    .filter({ hasText: 'Untriaged' })
    .first();
  if ((await untriaged.count()) > 0) {
    await untriaged.click();
    await page.waitForTimeout(400);
    await page.getByTestId('run-triage-btn').click();
    await page.waitForFunction(
      () => {
        const status = document.querySelector('[data-testid="triage-stream-status"]');
        return status ? /completed/i.test(status.textContent ?? '') : false;
      },
      undefined,
      { timeout: 20_000 },
    );
    await page.waitForTimeout(1_200);
  } else {
    await selectTriagedSignal(page);
    await page.waitForTimeout(1_200);
  }

  // Scene 5: CRM Pipeline (Kanban + Table)
  await page.getByTestId('nav-link-pipeline').click();
  await waitForPageReady(page, DESKTOP_ROUTES[4]!);
  await page.waitForTimeout(900);
  await page.getByTestId('pipeline-view-table').click();
  await page.waitForTimeout(900);

  // Scene 6: Credits & Workspace + Dark mode finale
  await page.getByTestId('nav-link-workspace').click();
  await waitForPageReady(page, DESKTOP_ROUTES[5]!);
  await page.waitForTimeout(1_000);
  await setTheme(page, 'dark');
  await page.waitForTimeout(900);

  await page.getByTestId('nav-link-overview').click();
  await waitForPageReady(page, DESKTOP_ROUTES[0]!);
  await page.waitForTimeout(1_200);
}

async function encodeFramesToMp4(
  framesDir: string,
  frames: ReadonlyArray<{ file: string; durationSec: number }>,
  outputMp4: string,
): Promise<void> {
  const concatLines: string[] = [];
  for (const frame of frames) {
    concatLines.push(`file '${frame.file}'`);
    concatLines.push(`duration ${frame.durationSec.toFixed(4)}`);
  }
  const last = frames[frames.length - 1];
  if (last) {
    concatLines.push(`file '${last.file}'`);
  }
  const listPath = path.join(framesDir, 'frames.txt');
  await fs.writeFile(listPath, `${concatLines.join('\n')}\n`, 'utf8');

  await new Promise<void>((resolve, reject) => {
    const proc = spawn(
      'ffmpeg',
      [
        '-y',
        '-f',
        'concat',
        '-safe',
        '0',
        '-i',
        listPath,
        '-vf',
        'scale=1280:720:force_original_aspect_ratio=decrease:out_range=tv,pad=1280:720:(ow-iw)/2:(oh-ih)/2,fps=24,format=yuv420p',
        '-c:v',
        'libx264',
        '-pix_fmt',
        'yuv420p',
        '-color_range',
        'tv',
        '-crf',
        '22',
        '-movflags',
        '+faststart',
        '-an',
        outputMp4,
      ],
      { stdio: ['ignore', 'ignore', 'pipe'] },
    );
    let stderr = '';
    proc.stderr?.on('data', (chunk: Buffer) => {
      stderr += chunk.toString('utf8');
    });
    proc.on('error', reject);
    proc.on('exit', (code) => {
      if (code === 0) {
        resolve();
      } else {
        reject(new Error(`ffmpeg frame encode exited with code ${code}: ${stderr.slice(-600)}`));
      }
    });
  });
}

async function captureDemoVideoViaScreencast(
  browser: Browser,
  outputMp4: string,
): Promise<void> {
  const framesDir = await fs.mkdtemp(path.join(os.tmpdir(), 'sf-media-frames-'));
  const context = await browser.newContext({
    viewport: { width: 1280, height: 720 },
    deviceScaleFactor: 1,
    colorScheme: 'light',
  });
  const captured: Array<{ file: string; tsMs: number }> = [];
  let frameIndex = 0;
  let pendingWrites: Promise<void>[] = [];
  let cdp: CDPSession | null = null;
  let screencastActive = false;
  let onScreencastFrame:
    | ((event: {
        data: string;
        metadata?: { timestamp?: number };
        sessionId: number;
      }) => void)
    | null = null;
  try {
    const page = await context.newPage();
    cdp = await context.newCDPSession(page);
    onScreencastFrame = (event) => {
      const idx = frameIndex++;
      const filename = path.join(framesDir, `frame-${String(idx).padStart(5, '0')}.jpg`);
      const tsMs = typeof event.metadata?.timestamp === 'number'
        ? event.metadata.timestamp * 1000
        : Date.now();
      const buf = Buffer.from(event.data, 'base64');
      captured.push({ file: filename, tsMs });
      pendingWrites.push(fs.writeFile(filename, buf));
      void cdp?.send('Page.screencastFrameAck', { sessionId: event.sessionId }).catch(() => {});
    };
    cdp.on('Page.screencastFrame', onScreencastFrame);
    await cdp.send('Page.startScreencast', {
      format: 'jpeg',
      quality: 88,
      maxWidth: 1280,
      maxHeight: 720,
      everyNthFrame: 1,
    });
    screencastActive = true;

    await runDemoWalkthrough(page);
    await cdp.send('Page.stopScreencast').catch(() => {});
    screencastActive = false;
    await Promise.all(pendingWrites);

    if (captured.length < 2) {
      throw new Error(`Screencast produced too few frames (${captured.length}).`);
    }
    const frames = captured.map((entry, idx) => {
      const next = captured[idx + 1];
      const deltaSec = next ? Math.max(0.04, Math.min(2.5, (next.tsMs - entry.tsMs) / 1000)) : 0.6;
      return { file: entry.file, durationSec: deltaSec };
    });
    await encodeFramesToMp4(framesDir, frames, outputMp4);
    console.log(
      `[media] Saved demo video via CDP screencast + ffmpeg: card4-demo-video.mp4 (${captured.length} frames, 1280x720 H.264)`,
    );
  } finally {
    if (cdp && onScreencastFrame) {
      cdp.off('Page.screencastFrame', onScreencastFrame);
    }
    if (cdp && screencastActive) {
      await cdp.send('Page.stopScreencast').catch(() => {});
    }
    await Promise.allSettled(pendingWrites);
    pendingWrites = [];
    await context.close();
    await fs.rm(framesDir, { recursive: true, force: true });
  }
}

async function captureDemoVideo(browser: Browser): Promise<void> {
  const outputMp4 = path.join(MEDIA_DIR, 'card4-demo-video.mp4');
  const tempVideoDir = await fs.mkdtemp(path.join(os.tmpdir(), 'sf-media-video-'));
  let videoPath: string | null = null;
  let useScreencastFallback = false;

  const context = await browser.newContext({
    viewport: { width: 1280, height: 720 },
    deviceScaleFactor: 1,
    colorScheme: 'light',
    recordVideo: {
      dir: tempVideoDir,
      size: { width: 1280, height: 720 },
    },
  });
  try {
    let page: Page | null = null;
    try {
      page = await context.newPage();
    } catch (err) {
      const msg = (err as Error).message || '';
      if (/ffmpeg/i.test(msg)) {
        useScreencastFallback = true;
      } else {
        throw err;
      }
    }

    if (page) {
      await runDemoWalkthrough(page);
      const video = page.video();
      if (video) {
        videoPath = await video.path();
      }
    }
  } finally {
    await context.close();
  }

  try {
    if (useScreencastFallback) {
      console.warn(
        '[media] Playwright bundled ffmpeg unavailable; falling back to CDP screencast + system ffmpeg.',
      );
      await captureDemoVideoViaScreencast(browser, outputMp4);
      return;
    }
    if (!videoPath) {
      throw new Error('Playwright did not produce a recorded video file.');
    }
    await transcodeToMp4(videoPath, outputMp4);
    console.log('[media] Saved demo video: card4-demo-video.mp4 (1280x720 H.264)');
  } finally {
    await fs.rm(tempVideoDir, { recursive: true, force: true });
  }
}

async function writeShowcaseCopy(): Promise<void> {
  const copy = `# SignalFlow AI — Portfolio Showcase Copy Draft

## Headline
**SignalFlow AI: Multi-Tenant B2B Buyer-Intent & HITL AI Lead Triage SaaS**

## Subtitle
Production-style Next.js 15, PostgreSQL 16, Drizzle ORM, and transactional job-queue engineering — zero Redis, strict credit guardrails, memory-only BYOK streaming AI, and human-in-the-loop CRM workflows.

---

## Executive Summary
SignalFlow AI is a self-hostable, auditable multi-tenant SaaS foundation designed for English B2B SaaS and DevTools teams. It monitors public buyer-intent signals across developer communities (\`Reddit\`, \`GitHub Issues\`, \`Hacker News\`, \`Product Hunt\`, \`Web Communities\`, and optional safe HTTPS feeds), streams structured AI lead triage with Zod-validated output invariants, and routes qualified prospects into a human-in-the-loop CRM pipeline with strict credit accounting.

The same codebase runs in two operating modes:
- **Zero-DB Live Demo (\`STORAGE_DRIVER=memory\`)**: Instant zero-login evaluation with session-isolated workspaces (\`CloudPulse DevTools\` & \`MetricForge Analytics\`), switchable RBAC roles (\`Owner\`, \`Analyst\`, \`Viewer\`), and 1-click Reset Demo.
- **Self-Hosted Production (\`STORAGE_DRIVER=postgres\`)**: 13-table PostgreSQL 16 schema, \`FOR UPDATE SKIP LOCKED\` transactional job queue (zero Redis), standalone background worker daemon, and 4-service Docker Compose stack.

---

## Key Engineering Highlights
1. **Framework-Agnostic Domain Core**: \`src/core/\` and \`src/worker/\` carry zero Next.js or React imports, enforced by ESLint rules and automated delivery audits.
2. **Five Credit & Execution Guardrails**:
   - Weighted integer cost table per source and AI action;
   - Atomic 2-phase reserve / commit / refund accounting (zero negative balance drift under parallel load);
   - Owner-configurable per-run and monthly credit ceilings with lazy UTC rollover;
   - Signal deduplication (\`tenant_id + source + external_id\`) and atomic single-transaction \`Idempotency-Key\` replay;
   - Committed sliding-window rate limits, pinned-DNS SSRF validation, bounded exponential backoff, and dead-letter auto-refund.
3. **BYOK Memory-Only & HITL Safety**: OpenAI-compatible API keys stay strictly inside React tab memory (never persisted to Web Storage, cookies, DB, or logs), with literal secret scrubbing and explicit human approval gating before copy.
4. **Formula-Safe CRM Exports**: Unconditionally double-quoted RFC-4180 CSV and JSON exports with formula-injection neutralization and hardened download headers.

---

## Tech Stack
- **Frontend**: Next.js 15 (App Router, standalone), React 19, TypeScript (strict), Tailwind CSS v4, Radix UI, Recharts, Lucide Icons, Light & Dark Themes
- **Core & Persistence**: PostgreSQL 16, Drizzle ORM, SQL migrations, \`FOR UPDATE SKIP LOCKED\` job queue, standalone Node 22 worker (\`tsx\`)
- **Validation & Security**: Zod schemas, SSRF-pinned \`node:https\` fetch, server-side RBAC (\`403\`), cross-tenant \`404\` isolation, RFC-4180 CSV safety
- **Quality & CI**: Vitest (unit, concurrency, dual-storage parity), real PostgreSQL 16 integration suite, 3-layer Playwright suite (UI E2E POM, API Contract & Security, AI Output Evals), GitHub Actions CI, portable clean-delivery audit script

---

## Visual Media Index
- \`card4-cover-light.png\` — Light Overview dashboard (\`2880x1800\` retina)
- \`card4-cover-dark.png\` — Dark AI Lead Triage split-pane with completed triage & HITL review (\`2880x1800\` retina)
- \`card4-architecture-qa.png\` — Credits & Workspace guardrails, cost table, and reconciled append-only ledger (\`2880x1800\` retina)
- \`card4-demo-video.mp4\` — Interactive end-to-end walkthrough (\`1280x720\` H.264 \`yuv420p\`)

---

## Local Evaluation
\`\`\`bash
npm ci && npm run build && npm run start
# Open http://127.0.0.1:3101 (Zero-DB Live Demo)
\`\`\`

For self-hosted PostgreSQL + standalone worker:
\`\`\`bash
docker compose up --build
\`\`\`
`;
  await fs.writeFile(path.join(MEDIA_DIR, 'showcase-copy.md'), copy, 'utf8');
  console.log('[media] Saved showcase copy: portfolio-media/showcase-copy.md');
}

async function main(): Promise<void> {
  await fs.mkdir(QA_DIR, { recursive: true });
  await fs.mkdir(MEDIA_DIR, { recursive: true });

  let serverProc: ChildProcess | null = null;
  let browser: Browser | null = null;

  try {
    if (!(await isServerHealthy())) {
      console.log('[media] Starting built Next.js production server on port 3101...');
      serverProc = startServer();
      await waitForServer();
    } else {
      console.log('[media] Reusing running server on http://127.0.0.1:3101');
    }

    browser = await launchBrowser();

    const desktopFiles = await captureQaSet(
      browser,
      { width: 1440, height: 900 },
      'desktop',
      DESKTOP_ROUTES,
    );
    const mobileFiles = await captureQaSet(
      browser,
      { width: 390, height: 844 },
      'mobile',
      MOBILE_ROUTES,
    );
    console.log(
      `[media] Completed ${desktopFiles.length + mobileFiles.length} QA captures in artifacts/ui-shots/signalflow-mvp/`,
    );

    await capturePortfolioCovers(browser);
    await captureDemoVideo(browser);
    await writeShowcaseCopy();
  } finally {
    if (browser) {
      await browser.close();
    }
    await stopServer(serverProc);
  }
}

main().catch((err) => {
  console.error('[media] Capture failed:', err);
  process.exit(1);
});
