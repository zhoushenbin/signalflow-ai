import { expect, type Locator, type Page } from '@playwright/test';
import { assertChartSvgPositiveBounds } from './app-shell.page';

export class CompetitorsPage {
  readonly page: Page;
  readonly root: Locator;
  readonly summaryGrid: Locator;
  readonly comparisonChart: Locator;
  readonly clusterList: Locator;

  constructor(page: Page) {
    this.page = page;
    this.root = page.getByTestId('page-competitors');
    this.summaryGrid = page.getByTestId('competitor-summary-grid');
    this.comparisonChart = page.getByTestId('chart-competitor-comparison');
    this.clusterList = page.getByTestId('competitor-cluster-list');
  }

  competitorCard(slug: string): Locator {
    return this.page.getByTestId(`competitor-card-${slug}`);
  }

  async goto(): Promise<void> {
    await this.page.goto('/competitors', { waitUntil: 'domcontentloaded' });
    await expect(this.root).toBeVisible();
    await this.page.waitForLoadState('networkidle');
  }

  async assertLoaded(): Promise<void> {
    await expect(this.root).toBeVisible();
    await expect(this.summaryGrid).toBeVisible();
    await expect(this.clusterList).toBeVisible();
    await assertChartSvgPositiveBounds(
      this.comparisonChart,
      'chart-competitor-comparison',
    );
  }

  async openCompetitorClusterInTriage(competitorName: string): Promise<void> {
    const link = this.clusterList
      .locator(`a[href="/triage?competitor=${encodeURIComponent(competitorName)}"]`)
      .first();
    await expect(link).toBeVisible();
    await link.click();
    await expect(this.page).toHaveURL(
      new RegExp(`/triage\\?competitor=${encodeURIComponent(competitorName)}`),
    );
    await expect(this.page.getByTestId('page-triage')).toBeVisible();
    await this.page.waitForLoadState('networkidle');
  }
}
