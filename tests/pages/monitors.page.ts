import { expect, type Locator, type Page } from '@playwright/test';
import { selectRadixOption } from './app-shell.page';

export class MonitorsPage {
  readonly page: Page;
  readonly root: Locator;
  readonly newMonitorBtn: Locator;
  readonly monitorDialog: Locator;
  readonly monitorNameInput: Locator;
  readonly monitorSourceSelect: Locator;
  readonly monitorKeywordsInput: Locator;
  readonly monitorFeedUrlInput: Locator;
  readonly monitorSubmitBtn: Locator;
  readonly jobsTable: Locator;

  constructor(page: Page) {
    this.page = page;
    this.root = page.getByTestId('page-monitors');
    this.newMonitorBtn = page.getByTestId('new-monitor-btn');
    this.monitorDialog = page.getByTestId('monitor-dialog');
    this.monitorNameInput = page.getByTestId('monitor-name-input');
    this.monitorSourceSelect = page.getByTestId('monitor-source-select');
    this.monitorKeywordsInput = page.getByTestId('monitor-keywords-input');
    this.monitorFeedUrlInput = page.getByTestId('monitor-feed-url-input');
    this.monitorSubmitBtn = page.getByTestId('monitor-submit-btn');
    this.jobsTable = page.getByTestId('jobs-table');
  }

  monitorCard(id: string): Locator {
    return this.page.getByTestId(`monitor-card-${id}`);
  }

  monitorRunBtn(id: string): Locator {
    return this.page.getByTestId(`monitor-run-btn-${id}`);
  }

  jobsFilter(status: string): Locator {
    return this.page.getByTestId(`jobs-filter-${status}`);
  }

  jobRow(id: string): Locator {
    return this.page.getByTestId(`job-row-${id}`);
  }

  jobCancelBtn(id: string): Locator {
    return this.page.getByTestId(`job-cancel-btn-${id}`);
  }

  jobRetryBtn(id: string): Locator {
    return this.page.getByTestId(`job-retry-btn-${id}`);
  }

  async goto(): Promise<void> {
    await this.page.goto('/monitors', { waitUntil: 'domcontentloaded' });
    await expect(this.root).toBeVisible();
    await this.page.waitForLoadState('networkidle');
  }

  async createMonitor(input: {
    name: string;
    sourceLabel: string | RegExp;
    keywords: string;
    targetUrl?: string;
  }): Promise<string> {
    await this.newMonitorBtn.click();
    await expect(this.monitorDialog).toBeVisible();
    await this.monitorNameInput.fill(input.name);
    await selectRadixOption(this.page, this.monitorSourceSelect, input.sourceLabel);
    await this.monitorKeywordsInput.fill(input.keywords);
    if (input.targetUrl) {
      await this.monitorFeedUrlInput.fill(input.targetUrl);
    }

    const createResponsePromise = this.page.waitForResponse(
      (res) =>
        res.url().includes('/api/monitors') &&
        res.request().method() === 'POST' &&
        res.status() === 201,
    );
    await this.monitorSubmitBtn.click();
    const res = await createResponsePromise;
    const body = (await res.json()) as { monitor: { id: string } };
    await expect(this.monitorDialog).toBeHidden();
    await expect(this.monitorCard(body.monitor.id)).toBeVisible();
    return body.monitor.id;
  }

  async runMonitor(monitorId: string): Promise<string> {
    const runResponsePromise = this.page.waitForResponse(
      (res) =>
        res.url().includes(`/api/monitors/${monitorId}/run`) &&
        res.request().method() === 'POST' &&
        res.status() === 201,
    );
    await this.monitorRunBtn(monitorId).click();
    const res = await runResponsePromise;
    const body = (await res.json()) as { job: { id: string } };
    return body.job.id;
  }

  async waitForJobStatus(jobId: string, expectedLabel: string): Promise<void> {
    await expect(this.jobRow(jobId)).toContainText(expectedLabel, {
      timeout: 20_000,
    });
  }
}
