import {
  expect,
  type ConsoleMessage,
  type Locator,
  type Page,
  type Response,
} from '@playwright/test';

export type NavKey =
  | 'overview'
  | 'monitors'
  | 'competitors'
  | 'triage'
  | 'pipeline'
  | 'workspace';

export type WorkspaceRole = 'Owner' | 'Analyst' | 'Viewer';

export const APP_ROUTES: ReadonlyArray<{
  key: NavKey;
  path: string;
  rootTestId: string;
}> = [
  { key: 'overview', path: '/', rootTestId: 'page-overview' },
  { key: 'monitors', path: '/monitors', rootTestId: 'page-monitors' },
  { key: 'competitors', path: '/competitors', rootTestId: 'page-competitors' },
  { key: 'triage', path: '/triage', rootTestId: 'page-triage' },
  { key: 'pipeline', path: '/pipeline', rootTestId: 'page-pipeline' },
  { key: 'workspace', path: '/workspace', rootTestId: 'page-workspace' },
];

export interface RuntimeErrorCollector {
  consoleErrors: string[];
  pageErrors: string[];
  hydrationWarnings: string[];
  rechartsWarnings: string[];
  reset(): void;
  dispose(): void;
  assertClean(contextLabel: string): void;
}

const HYDRATION_PATTERN =
  /hydration|did not match|text content does not match|server rendered html/i;
const RECHARTS_DIMENSION_PATTERN =
  /width\s*\(\s*-1\s*\)|height\s*\(\s*-1\s*\)|should be greater than 0/i;

export function createRuntimeErrorCollector(page: Page): RuntimeErrorCollector {
  const consoleErrors: string[] = [];
  const pageErrors: string[] = [];
  const hydrationWarnings: string[] = [];
  const rechartsWarnings: string[] = [];

  const onConsole = (msg: ConsoleMessage) => {
    const type = msg.type();
    const text = msg.text();

    if (HYDRATION_PATTERN.test(text)) {
      hydrationWarnings.push(`[${type}] ${text}`);
    }
    if (RECHARTS_DIMENSION_PATTERN.test(text)) {
      rechartsWarnings.push(`[${type}] ${text}`);
    }
    if (type === 'error') {
      consoleErrors.push(text);
    }
  };

  const onPageError = (err: Error) => {
    pageErrors.push(err.message || String(err));
  };

  page.on('console', onConsole);
  page.on('pageerror', onPageError);

  return {
    consoleErrors,
    pageErrors,
    hydrationWarnings,
    rechartsWarnings,
    reset() {
      consoleErrors.length = 0;
      pageErrors.length = 0;
      hydrationWarnings.length = 0;
      rechartsWarnings.length = 0;
    },
    dispose() {
      page.off('console', onConsole);
      page.off('pageerror', onPageError);
    },
    assertClean(contextLabel: string) {
      expect(
        pageErrors,
        `${contextLabel}: unexpected pageerror(s)`,
      ).toEqual([]);
      expect(
        consoleErrors,
        `${contextLabel}: unexpected console.error(s)`,
      ).toEqual([]);
      expect(
        hydrationWarnings,
        `${contextLabel}: unexpected React hydration warning(s)`,
      ).toEqual([]);
      expect(
        rechartsWarnings,
        `${contextLabel}: unexpected Recharts dimension warning(s)`,
      ).toEqual([]);
    },
  };
}

export async function selectRadixOption(
  page: Page,
  trigger: Locator,
  optionLabel: string | RegExp,
): Promise<void> {
  await trigger.click();
  const listbox = page.getByRole('listbox');
  await expect(listbox).toBeVisible();
  const option =
    typeof optionLabel === 'string'
      ? listbox.getByRole('option', { name: optionLabel, exact: true })
      : listbox.getByRole('option', { name: optionLabel });
  await option.click();
}

export async function assertSafeExternalLinks(container: Locator): Promise<void> {
  const allLinks = container.locator('a[href]');
  const totalCount = await allLinks.count();
  let externalCount = 0;

  for (let i = 0; i < totalCount; i += 1) {
    const link = allLinks.nth(i);
    const href = (await link.getAttribute('href')) ?? '';
    // Skip internal relative navigation links (e.g. /triage, /pipeline)
    if (href.startsWith('/') || href.startsWith('#')) {
      continue;
    }

    externalCount += 1;
    expect(
      href.startsWith('https://') || href.startsWith('http://'),
      `non-relative link protocol must be http(s): got ${href}`,
    ).toBe(true);

    const target = await link.getAttribute('target');
    expect(target, `external link ${href} must open in _blank`).toBe('_blank');

    const rel = await link.getAttribute('rel');
    const relTokens = (rel ?? '').split(/\s+/).filter(Boolean);
    expect(relTokens, 'external link rel must include noopener').toContain('noopener');
    expect(relTokens, 'external link rel must include noreferrer').toContain('noreferrer');
  }

  expect(
    externalCount,
    'expected at least one verified external signal link inside container',
  ).toBeGreaterThan(0);
}

export async function assertChartSvgPositiveBounds(
  chartCard: Locator,
  label: string,
): Promise<void> {
  const svg = chartCard.locator('.recharts-wrapper svg').first();
  await expect(svg, `${label}: chart SVG must be visible`).toBeVisible();
  const box = await svg.boundingBox();
  expect(box, `${label}: chart SVG bounding box must exist`).not.toBeNull();
  expect(box!.width, `${label}: chart SVG width must be > 0`).toBeGreaterThan(0);
  expect(box!.height, `${label}: chart SVG height must be > 0`).toBeGreaterThan(0);
}

const ROUTE_API_PATTERNS: Readonly<Record<NavKey, ReadonlyArray<RegExp>>> = {
  overview: [/\/api\/overview(?:\?|$)/],
  monitors: [/\/api\/monitors(?:\?|$)/, /\/api\/jobs(?:\?|$)/],
  competitors: [/\/api\/competitors(?:\?|$)/],
  triage: [/\/api\/signals(?:\?|$)/],
  pipeline: [/\/api\/leads(?:\?|$)/],
  workspace: [/\/api\/workspace\/credits(?:\?|$)/, /\/api\/workspace\/ledger(?:\?|$)/],
};

export function navKeyFromPath(pathOrUrl: string): NavKey {
  const pathname = new URL(pathOrUrl, 'http://127.0.0.1:3101').pathname;
  if (pathname.startsWith('/monitors')) return 'monitors';
  if (pathname.startsWith('/competitors')) return 'competitors';
  if (pathname.startsWith('/triage')) return 'triage';
  if (pathname.startsWith('/pipeline')) return 'pipeline';
  if (pathname.startsWith('/workspace')) return 'workspace';
  return 'overview';
}

async function flushUiFrames(page: Page): Promise<void> {
  await page.evaluate(
    () =>
      new Promise<void>((resolve) => {
        requestAnimationFrame(() => requestAnimationFrame(() => resolve()));
      }),
  );
}

export async function waitForRouteApiResponses(
  page: Page,
  key: NavKey,
  action: () => Promise<void>,
): Promise<Response[]> {
  const waiters = ROUTE_API_PATTERNS[key].map((pattern) =>
    page.waitForResponse(
      (res) =>
        pattern.test(res.url()) &&
        res.request().method() === 'GET' &&
        res.status() === 200,
    ),
  );
  const [responses] = await Promise.all([Promise.all(waiters), action()]);
  await Promise.all(responses.map((res) => res.finished()));
  await flushUiFrames(page);
  return responses;
}

export async function waitForRouteSettled(page: Page, key: NavKey): Promise<void> {
  if (key === 'overview') {
    const root = page.getByTestId('page-overview');
    await expect(root).toBeVisible();
    await expect(page.getByTestId('kpi-active-signals')).toBeVisible();
    await expect(page.getByTestId('kpi-credits-remaining')).toBeVisible();
    await expect(page.getByTestId('queue-health-widget')).toBeVisible();
    await expect(page.getByTestId('overview-high-intent-list')).toBeVisible();
    await expect(root.locator('.animate-pulse')).toHaveCount(0);
  } else if (key === 'monitors') {
    const root = page.getByTestId('page-monitors');
    await expect(root).toBeVisible();
    await expect(page.getByTestId('jobs-table')).toBeVisible();
    await expect(root.locator('.animate-pulse')).toHaveCount(0);
  } else if (key === 'competitors') {
    const root = page.getByTestId('page-competitors');
    await expect(root).toBeVisible();
    await expect(page.getByTestId('competitor-summary-grid')).toBeVisible();
    await expect(page.getByTestId('competitor-cluster-list')).toBeVisible();
    await expect(root.locator('.animate-pulse')).toHaveCount(0);
  } else if (key === 'triage') {
    const root = page.getByTestId('page-triage');
    await expect(root).toBeVisible();
    await expect(page.getByTestId('signal-list')).toBeVisible();
    await expect(root.locator('.animate-pulse')).toHaveCount(0);
  } else if (key === 'pipeline') {
    const root = page.getByTestId('page-pipeline');
    await expect(root).toBeVisible();
    await expect(root.locator('.animate-pulse')).toHaveCount(0);
  } else if (key === 'workspace') {
    const root = page.getByTestId('page-workspace');
    await expect(root).toBeVisible();
    await expect(page.getByTestId('credit-balance-value')).toBeVisible();
    await expect(page.getByTestId('settings-monthly-cap-input')).toHaveValue(/^\d+$/);
    await expect(page.getByTestId('settings-per-run-cap-input')).toHaveValue(/^\d+$/);
    await expect(page.getByTestId('ledger-table')).toBeVisible();
    await expect(root.locator('.animate-pulse')).toHaveCount(0);
  }
}

export async function gotoAndWaitForRoute(
  page: Page,
  path: string,
  key: NavKey,
): Promise<void> {
  await waitForRouteApiResponses(page, key, async () => {
    await page.goto(path, { waitUntil: 'domcontentloaded' });
  });
  await waitForRouteSettled(page, key);
}

export class AppShellPage {
  readonly page: Page;
  readonly sidebarNav: Locator;
  readonly mobileBottomNav: Locator;
  readonly tenantSwitcher: Locator;
  readonly roleSwitcher: Locator;
  readonly roleReadonlyBanner: Locator;
  readonly themeToggle: Locator;
  readonly byokStatusBadge: Locator;
  readonly resetDemoBtn: Locator;

  constructor(page: Page) {
    this.page = page;
    this.sidebarNav = page.getByTestId('sidebar-nav');
    this.mobileBottomNav = page.getByTestId('mobile-bottom-nav');
    this.tenantSwitcher = page.getByTestId('tenant-switcher');
    this.roleSwitcher = page.getByTestId('role-switcher');
    this.roleReadonlyBanner = page.getByTestId('role-readonly-banner');
    this.themeToggle = page.getByTestId('theme-toggle');
    this.byokStatusBadge = page.getByTestId('byok-status-badge');
    this.resetDemoBtn = page.getByTestId('reset-demo-btn');
  }

  navLink(key: NavKey): Locator {
    return this.page.getByTestId(`nav-link-${key}`);
  }

  mobileNavLink(key: NavKey): Locator {
    return this.page.getByTestId(`mobile-nav-link-${key}`);
  }

  private async mutateSessionAndWaitForRoute(
    urlFragment: string,
    method: 'PATCH' | 'POST',
    action: () => Promise<void>,
  ): Promise<void> {
    const currentKey = navKeyFromPath(this.page.url());
    let sessionResponded = false;

    const waitSession = this.page.waitForResponse((res) => {
      const matched =
        res.url().includes(urlFragment) &&
        res.request().method() === method &&
        res.status() === 200;
      if (matched) {
        sessionResponded = true;
      }
      return matched;
    });

    const waitRouteGets = ROUTE_API_PATTERNS[currentKey].map((pattern) =>
      this.page.waitForResponse(
        (res) =>
          sessionResponded &&
          pattern.test(res.url()) &&
          res.request().method() === 'GET' &&
          res.status() === 200,
      ),
    );

    const [sessionRes, routeResponses] = await Promise.all([
      waitSession,
      Promise.all(waitRouteGets),
      action(),
    ]);
    await sessionRes.finished();
    await Promise.all(routeResponses.map((res) => res.finished()));
    await flushUiFrames(this.page);
    await waitForRouteSettled(this.page, currentKey);
  }

  async goto(path = '/'): Promise<void> {
    const key = navKeyFromPath(path);
    await gotoAndWaitForRoute(this.page, path, key);
  }

  async navigateDesktop(key: NavKey, expectedRootTestId: string): Promise<void> {
    await expect(this.sidebarNav).toBeVisible();
    const currentKey = navKeyFromPath(this.page.url());
    if (currentKey !== key) {
      await waitForRouteApiResponses(this.page, key, async () => {
        await this.navLink(key).click();
      });
    } else {
      await this.navLink(key).click();
    }
    await expect(this.page.getByTestId(expectedRootTestId)).toBeVisible();
    await waitForRouteSettled(this.page, key);
  }

  async navigateMobile(key: NavKey, expectedRootTestId: string): Promise<void> {
    await expect(this.mobileBottomNav).toBeVisible();
    const currentKey = navKeyFromPath(this.page.url());
    if (currentKey !== key) {
      await waitForRouteApiResponses(this.page, key, async () => {
        await this.mobileNavLink(key).click();
      });
    } else {
      await this.mobileNavLink(key).click();
    }
    await expect(this.page.getByTestId(expectedRootTestId)).toBeVisible();
    await waitForRouteSettled(this.page, key);
  }

  async switchTenant(tenantName: 'CloudPulse DevTools' | 'MetricForge Analytics'): Promise<void> {
    await expect(this.tenantSwitcher).toBeEnabled();
    await this.mutateSessionAndWaitForRoute('/api/session', 'PATCH', async () => {
      await selectRadixOption(this.page, this.tenantSwitcher, tenantName);
    });
    await expect(this.tenantSwitcher).toContainText(tenantName);
  }

  async switchRole(role: WorkspaceRole): Promise<void> {
    await expect(this.roleSwitcher).toBeEnabled();
    await this.mutateSessionAndWaitForRoute('/api/session', 'PATCH', async () => {
      await selectRadixOption(this.page, this.roleSwitcher, role);
    });
    await expect(this.roleSwitcher).toContainText(role);
  }

  async setTheme(target: 'light' | 'dark'): Promise<void> {
    const isCurrentlyDark = await this.isDarkTheme();
    const wantsDark = target === 'dark';
    if (isCurrentlyDark !== wantsDark) {
      await this.themeToggle.click();
    }
    await expect
      .poll(async () => this.isDarkTheme(), {
        message: `expected theme to become ${target}`,
      })
      .toBe(wantsDark);
  }

  async isDarkTheme(): Promise<boolean> {
    return this.page.evaluate(() =>
      document.documentElement.classList.contains('dark'),
    );
  }

  async resetDemoViaShell(): Promise<void> {
    await this.mutateSessionAndWaitForRoute('/api/session/reset', 'POST', async () => {
      await this.resetDemoBtn.click();
    });
    await expect(this.tenantSwitcher).toContainText('CloudPulse DevTools');
    await expect(this.roleSwitcher).toContainText('Owner');
  }

  async assertNoHorizontalOverflow(label: string): Promise<void> {
    const dims = await this.page.evaluate(() => ({
      scrollWidth: document.documentElement.scrollWidth,
      innerWidth: window.innerWidth,
    }));
    expect(
      dims.scrollWidth,
      `${label}: horizontal overflow detected (scrollWidth=${dims.scrollWidth}, innerWidth=${dims.innerWidth})`,
    ).toBeLessThanOrEqual(dims.innerWidth);
  }
}
