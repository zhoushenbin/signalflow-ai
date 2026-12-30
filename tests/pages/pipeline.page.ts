import { expect, type Download, type Locator, type Page } from '@playwright/test';
import { selectRadixOption } from './app-shell.page';

export class PipelinePage {
  readonly page: Page;
  readonly root: Locator;
  readonly viewKanbanBtn: Locator;
  readonly viewTableBtn: Locator;
  readonly exportCsvBtn: Locator;
  readonly exportJsonBtn: Locator;
  readonly leadDetailDialog: Locator;
  readonly leadNotesTextarea: Locator;
  readonly leadSaveBtn: Locator;
  readonly leadAuditLog: Locator;

  constructor(page: Page) {
    this.page = page;
    this.root = page.getByTestId('page-pipeline');
    this.viewKanbanBtn = page.getByTestId('pipeline-view-kanban');
    this.viewTableBtn = page.getByTestId('pipeline-view-table');
    this.exportCsvBtn = page.getByTestId('pipeline-export-csv-btn');
    this.exportJsonBtn = page.getByTestId('pipeline-export-json-btn');
    this.leadDetailDialog = page.getByTestId('lead-detail-dialog');
    this.leadNotesTextarea = page.getByTestId('lead-notes-textarea');
    this.leadSaveBtn = page.getByTestId('lead-save-btn');
    this.leadAuditLog = page.getByTestId('lead-audit-log');
  }

  column(stage: string): Locator {
    return this.page.getByTestId(`pipeline-column-${stage}`);
  }

  leadCard(id: string): Locator {
    return this.page.getByTestId(`lead-card-${id}`);
  }

  leadStageSelect(id: string): Locator {
    return this.page.getByTestId(`lead-stage-select-${id}`);
  }

  async goto(): Promise<void> {
    await this.page.goto('/pipeline', { waitUntil: 'domcontentloaded' });
    await expect(this.root).toBeVisible();
    await this.page.waitForLoadState('networkidle');
  }

  async switchView(mode: 'kanban' | 'table'): Promise<void> {
    const trigger = mode === 'kanban' ? this.viewKanbanBtn : this.viewTableBtn;
    await trigger.click();
    await expect(trigger).toHaveAttribute('data-state', 'active');
  }

  async transitionLeadStage(leadId: string, nextStage: string): Promise<void> {
    const waitPatch = this.page.waitForResponse(
      (res) =>
        res.url().includes(`/api/leads/${leadId}`) &&
        res.request().method() === 'PATCH' &&
        res.status() === 200,
    );
    await selectRadixOption(this.page, this.leadStageSelect(leadId), nextStage);
    await waitPatch;
    await expect(this.column(nextStage).getByTestId(`lead-card-${leadId}`)).toBeVisible();
  }

  async openLeadDetail(leadId: string): Promise<void> {
    await this.leadCard(leadId).getByRole('button', { name: 'Inspect' }).click();
    await expect(this.leadDetailDialog).toBeVisible();
    await expect(this.leadNotesTextarea).toBeVisible();
    await expect(this.leadAuditLog).toBeVisible();
  }

  async saveLeadNotes(leadId: string, notes: string): Promise<void> {
    await this.leadNotesTextarea.fill(notes);
    const waitPatch = this.page.waitForResponse(
      (res) =>
        res.url().includes(`/api/leads/${leadId}`) &&
        res.request().method() === 'PATCH' &&
        res.status() === 200,
    );
    await this.leadSaveBtn.click();
    await waitPatch;
    await expect(this.leadDetailDialog).toContainText(/updated/i);
  }

  async downloadExport(format: 'csv' | 'json'): Promise<Download> {
    const trigger = format === 'csv' ? this.exportCsvBtn : this.exportJsonBtn;
    const [download] = await Promise.all([
      this.page.waitForEvent('download'),
      trigger.click(),
    ]);
    return download;
  }
}
