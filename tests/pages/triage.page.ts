import { expect, type Locator, type Page } from '@playwright/test';
import { assertSafeExternalLinks } from './app-shell.page';

export class TriagePage {
  readonly page: Page;
  readonly root: Locator;
  readonly filterSource: Locator;
  readonly filterSearch: Locator;
  readonly signalList: Locator;
  readonly detailPane: Locator;
  readonly runTriageBtn: Locator;
  readonly streamStatus: Locator;
  readonly intentScore: Locator;
  readonly buyingStage: Locator;
  readonly priority: Locator;
  readonly painPoints: Locator;
  readonly draftTextarea: Locator;
  readonly humanConfirmCheckbox: Locator;
  readonly approveReplyBtn: Locator;
  readonly approvedBadge: Locator;
  readonly promoteBtn: Locator;

  constructor(page: Page) {
    this.page = page;
    this.root = page.getByTestId('page-triage');
    this.filterSource = page.getByTestId('triage-filter-source');
    this.filterSearch = page.getByTestId('triage-filter-search');
    this.signalList = page.getByTestId('signal-list');
    this.detailPane = page.getByTestId('triage-detail-pane');
    this.runTriageBtn = page.getByTestId('run-triage-btn');
    this.streamStatus = page.getByTestId('triage-stream-status');
    this.intentScore = page.getByTestId('triage-intent-score');
    this.buyingStage = page.getByTestId('triage-buying-stage');
    this.priority = page.getByTestId('triage-priority');
    this.painPoints = page.getByTestId('triage-pain-points');
    this.draftTextarea = page.getByTestId('triage-draft-textarea');
    this.humanConfirmCheckbox = page.getByTestId('triage-human-confirm-checkbox');
    this.approveReplyBtn = page.getByTestId('triage-approve-reply-btn');
    this.approvedBadge = page.getByTestId('triage-approved-badge');
    this.promoteBtn = page.getByTestId('triage-promote-btn');
  }

  signalItem(id: string): Locator {
    return this.page.getByTestId(`signal-item-${id}`);
  }

  async goto(query = ''): Promise<void> {
    await this.page.goto(`/triage${query}`, { waitUntil: 'domcontentloaded' });
    await expect(this.root).toBeVisible();
    await this.page.waitForLoadState('networkidle');
  }

  async selectFirstUntriagedSignal(): Promise<string> {
    const candidate = this.signalList
      .locator('[data-testid^="signal-item-"]')
      .filter({ hasText: 'Untriaged' })
      .first();
    await expect(candidate).toBeVisible();
    const testId = await candidate.getAttribute('data-testid');
    expect(testId).toBeTruthy();
    await candidate.click();
    return testId!.replace('signal-item-', '');
  }

  async assertDetailExternalLinksSafe(): Promise<void> {
    await assertSafeExternalLinks(this.detailPane);
  }

  async runStreamingTriageAndWait(): Promise<void> {
    await expect(this.runTriageBtn).toBeEnabled();
    await this.runTriageBtn.click();
    await expect(this.streamStatus).toContainText(/completed/i, {
      timeout: 20_000,
    });
    await expect(this.intentScore).toBeVisible();
    await expect(this.buyingStage).toBeVisible();
    await expect(this.priority).toBeVisible();
    await expect(this.painPoints.locator('li').first()).toBeVisible();
  }
}
