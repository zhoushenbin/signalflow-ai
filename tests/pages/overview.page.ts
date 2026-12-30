import { expect, type Locator, type Page } from '@playwright/test';
import {
  assertChartSvgPositiveBounds,
  assertSafeExternalLinks,
} from './app-shell.page';

export class OverviewPage {
  readonly page: Page;
  readonly root: Locator;
  readonly kpiActiveSignals: Locator;
  readonly kpiQualifiedLeads: Locator;
  readonly kpiPipelineValue: Locator;
  readonly kpiCreditsRemaining: Locator;
  readonly chartSignalVolume: Locator;
  readonly chartSourceMix: Locator;
  readonly queueHealthWidget: Locator;
  readonly highIntentList: Locator;

  constructor(page: Page) {
    this.page = page;
    this.root = page.getByTestId('page-overview');
    this.kpiActiveSignals = page.getByTestId('kpi-active-signals');
    this.kpiQualifiedLeads = page.getByTestId('kpi-qualified-leads');
    this.kpiPipelineValue = page.getByTestId('kpi-pipeline-value');
    this.kpiCreditsRemaining = page.getByTestId('kpi-credits-remaining');
    this.chartSignalVolume = page.getByTestId('chart-signal-volume');
    this.chartSourceMix = page.getByTestId('chart-source-mix');
    this.queueHealthWidget = page.getByTestId('queue-health-widget');
    this.highIntentList = page.getByTestId('overview-high-intent-list');
  }

  async goto(): Promise<void> {
    await this.page.goto('/', { waitUntil: 'domcontentloaded' });
    await expect(this.root).toBeVisible();
    await this.page.waitForLoadState('networkidle');
  }

  async assertLoaded(): Promise<void> {
    await expect(this.root).toBeVisible();
    await expect(this.kpiActiveSignals).toBeVisible();
    await expect(this.kpiQualifiedLeads).toBeVisible();
    await expect(this.kpiPipelineValue).toBeVisible();
    await expect(this.kpiCreditsRemaining).toBeVisible();
    await expect(this.queueHealthWidget).toBeVisible();
    await expect(this.highIntentList).toBeVisible();
    await assertChartSvgPositiveBounds(this.chartSignalVolume, 'chart-signal-volume');
    await assertChartSvgPositiveBounds(this.chartSourceMix, 'chart-source-mix');
  }

  async assertExternalLinksSafe(): Promise<void> {
    await assertSafeExternalLinks(this.highIntentList);
  }

  async readCreditsRemaining(): Promise<number> {
    const raw = (await this.kpiCreditsRemaining.innerText()).replace(/[^0-9-]/g, '');
    return Number.parseInt(raw, 10);
  }

  async readActiveSignals(): Promise<number> {
    const raw = (await this.kpiActiveSignals.innerText()).replace(/[^0-9-]/g, '');
    return Number.parseInt(raw, 10);
  }
}
