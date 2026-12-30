import { type Locator, type Page } from '@playwright/test';
import { gotoAndWaitForRoute } from './app-shell.page';

export class WorkspacePage {
  readonly page: Page;
  readonly root: Locator;
  readonly creditBalanceValue: Locator;
  readonly creditMonthlyProgress: Locator;
  readonly creditCostTable: Locator;
  readonly monthlyCapInput: Locator;
  readonly perRunCapInput: Locator;
  readonly rateLimitInput: Locator;
  readonly allowHttpFeedSwitch: Locator;
  readonly settingsSaveBtn: Locator;
  readonly settingsOwnerOnlyNotice: Locator;
  readonly ledgerTable: Locator;
  readonly rbacMatrix: Locator;
  readonly byokApiKeyInput: Locator;
  readonly byokBaseUrlInput: Locator;
  readonly byokModelInput: Locator;
  readonly byokSaveBtn: Locator;
  readonly byokClearBtn: Locator;
  readonly resetDemoBtn: Locator;

  constructor(page: Page) {
    this.page = page;
    this.root = page.getByTestId('page-workspace');
    this.creditBalanceValue = page.getByTestId('credit-balance-value');
    this.creditMonthlyProgress = page.getByTestId('credit-monthly-progress');
    this.creditCostTable = page.getByTestId('credit-cost-table');
    this.monthlyCapInput = page.getByTestId('settings-monthly-cap-input');
    this.perRunCapInput = page.getByTestId('settings-per-run-cap-input');
    this.rateLimitInput = page.getByTestId('settings-rate-limit-input');
    this.allowHttpFeedSwitch = page.getByTestId('settings-allow-http-feed-switch');
    this.settingsSaveBtn = page.getByTestId('settings-save-btn');
    this.settingsOwnerOnlyNotice = page.getByTestId('settings-owner-only-notice');
    this.ledgerTable = page.getByTestId('ledger-table');
    this.rbacMatrix = page.getByTestId('rbac-matrix');
    this.byokApiKeyInput = page.getByTestId('byok-api-key-input');
    this.byokBaseUrlInput = page.getByTestId('byok-base-url-input');
    this.byokModelInput = page.getByTestId('byok-model-input');
    this.byokSaveBtn = page.getByTestId('byok-save-btn');
    this.byokClearBtn = page.getByTestId('byok-clear-btn');
    this.resetDemoBtn = page.getByTestId('workspace-reset-demo-btn');
  }

  ledgerFilter(type: string): Locator {
    return this.page.getByTestId(`ledger-filter-${type}`);
  }

  async goto(): Promise<void> {
    await gotoAndWaitForRoute(this.page, '/workspace', 'workspace');
  }

  async saveSettings(): Promise<void> {
    const waitPatch = this.page.waitForResponse(
      (res) =>
        res.url().includes('/api/workspace/settings') &&
        res.request().method() === 'PATCH' &&
        res.status() === 200,
    );
    await this.settingsSaveBtn.click();
    await waitPatch;
  }

  async filterLedger(type: string): Promise<void> {
    const waitLedger = this.page.waitForResponse((res) => {
      if (
        !res.url().includes('/api/workspace/ledger') ||
        res.request().method() !== 'GET' ||
        res.status() !== 200
      ) {
        return false;
      }
      const url = new URL(res.url());
      return type === 'all'
        ? !url.searchParams.has('entryType')
        : url.searchParams.get('entryType') === type;
    });
    await this.ledgerFilter(type).click();
    await waitLedger;
  }
}
