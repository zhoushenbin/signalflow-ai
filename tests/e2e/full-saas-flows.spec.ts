import fs from 'node:fs/promises';
import { expect, test } from '@playwright/test';
import {
  APP_ROUTES,
  AppShellPage,
  createRuntimeErrorCollector,
} from '../pages/app-shell.page';
import { CompetitorsPage } from '../pages/competitors.page';
import { MonitorsPage } from '../pages/monitors.page';
import { OverviewPage } from '../pages/overview.page';
import { PipelinePage } from '../pages/pipeline.page';
import { TriagePage } from '../pages/triage.page';
import { WorkspacePage } from '../pages/workspace.page';

test.describe('Layer 1 — Full SaaS UI E2E (POM, Desktop & Mobile, Light & Dark)', () => {
  test('TC-UI-01: All 6 pages render cleanly in Light & Dark modes with Overview charts & safe external links', async ({
    page,
  }) => {
    const collector = createRuntimeErrorCollector(page);
    const shell = new AppShellPage(page);
    const overview = new OverviewPage(page);

    try {
      await shell.goto('/');
      await shell.setTheme('light');

      // Light mode sweep across all 6 pages with populated data assertions
      for (const route of APP_ROUTES) {
        await shell.navigateDesktop(route.key, route.rootTestId);
        await expect(page.getByTestId(route.rootTestId)).toBeVisible();
        if (route.key === 'overview') {
          await overview.assertLoaded();
          await overview.assertExternalLinksSafe();
          const triageLinks = page
            .getByTestId('overview-high-intent-list')
            .locator('tbody a[href^="/triage"]');
          const triageLinkCount = await triageLinks.count();
          expect(triageLinkCount).toBeGreaterThan(0);
          for (let i = 0; i < triageLinkCount; i += 1) {
            await expect(triageLinks.nth(i)).toHaveAttribute(
              'href',
              /^\/triage\?signalId=[^&]+$/,
            );
          }
          expect(await overview.readActiveSignals()).toBeGreaterThan(0);
          expect(await overview.readCreditsRemaining()).toBe(250);
        } else if (route.key === 'monitors') {
          await expect(page.locator('[data-testid^="monitor-card-"]').first()).toBeVisible();
        } else if (route.key === 'competitors') {
          await expect(
            page.getByTestId('competitor-summary-grid').locator('[data-testid^="competitor-card-"]').first(),
          ).toBeVisible();
        } else if (route.key === 'triage') {
          await expect(page.locator('[data-testid^="signal-item-"]').first()).toBeVisible();
        } else if (route.key === 'pipeline') {
          await expect(page.locator('[data-testid^="lead-card-"]').first()).toBeVisible();
        } else if (route.key === 'workspace') {
          await expect(page.getByTestId('credit-balance-value')).toBeVisible();
          await expect(page.getByTestId('credit-balance-value')).toContainText('250');
        }
        collector.assertClean(`Light mode ${route.path}`);
      }

      // Switch to Dark mode and sweep all 6 pages with populated data assertions
      await shell.setTheme('dark');
      for (const route of APP_ROUTES) {
        await shell.navigateDesktop(route.key, route.rootTestId);
        await expect(page.getByTestId(route.rootTestId)).toBeVisible();
        expect(await shell.isDarkTheme()).toBe(true);
        if (route.key === 'overview') {
          await overview.assertLoaded();
          await overview.assertExternalLinksSafe();
        } else if (route.key === 'monitors') {
          await expect(page.locator('[data-testid^="monitor-card-"]').first()).toBeVisible();
        } else if (route.key === 'competitors') {
          await expect(
            page.getByTestId('competitor-summary-grid').locator('[data-testid^="competitor-card-"]').first(),
          ).toBeVisible();
        } else if (route.key === 'triage') {
          await expect(page.locator('[data-testid^="signal-item-"]').first()).toBeVisible();
        } else if (route.key === 'pipeline') {
          await expect(page.locator('[data-testid^="lead-card-"]').first()).toBeVisible();
        } else if (route.key === 'workspace') {
          await expect(page.getByTestId('credit-balance-value')).toBeVisible();
        }
        collector.assertClean(`Dark mode ${route.path}`);
      }

      // Restore light theme for cleanliness
      await shell.setTheme('light');
    } finally {
      collector.dispose();
    }
  });

  test('TC-UI-02: Responsive layout at Desktop 1440x900 & Mobile 390x844 with zero horizontal overflow', async ({
    page,
  }) => {
    const shell = new AppShellPage(page);

    // Desktop sweep
    await page.setViewportSize({ width: 1440, height: 900 });
    await shell.goto('/');
    for (const route of APP_ROUTES) {
      await shell.navigateDesktop(route.key, route.rootTestId);
      await expect(shell.sidebarNav).toBeVisible();
      await expect(shell.mobileBottomNav).toBeHidden();
      await shell.assertNoHorizontalOverflow(`Desktop 1440x900 ${route.path}`);
    }

    // Mobile sweep
    await page.setViewportSize({ width: 390, height: 844 });
    await shell.goto('/');
    for (const route of APP_ROUTES) {
      await shell.navigateMobile(route.key, route.rootTestId);
      await expect(shell.mobileBottomNav).toBeVisible();
      await expect(shell.sidebarNav).toBeHidden();
      await shell.assertNoHorizontalOverflow(`Mobile 390x844 ${route.path}`);
    }

    // All 6 mobile bottom nav items must have touch-friendly height >= 44px
    const mobileLinks = shell.mobileBottomNav.locator('a');
    await expect(mobileLinks).toHaveCount(6);
    for (let i = 0; i < 6; i += 1) {
      const box = await mobileLinks.nth(i).boundingBox();
      expect(box, `mobile nav item ${i} boundingBox`).not.toBeNull();
      expect(box!.height, `mobile nav item ${i} height >= 44px`).toBeGreaterThanOrEqual(44);
    }
  });

  test('TC-UI-03: Multi-tenant workspace switching isolates KPIs, monitors, signals, competitors & leads', async ({
    page,
  }) => {
    const shell = new AppShellPage(page);
    const overview = new OverviewPage(page);
    const monitors = new MonitorsPage(page);
    const competitors = new CompetitorsPage(page);
    const triage = new TriagePage(page);
    const pipeline = new PipelinePage(page);

    await overview.goto();
    expect(await overview.readCreditsRemaining()).toBe(250);
    await expect(overview.highIntentList).not.toContainText('ChartVortex');

    // Switch to MetricForge Analytics
    await shell.switchTenant('MetricForge Analytics');
    expect(await overview.readCreditsRemaining()).toBe(120);
    await expect(overview.root).toContainText('MetricForge Analytics');
    await expect(overview.highIntentList).not.toContainText('TraceGrid');

    // Monitors isolated (positive MetricForge monitor rendered, zero CloudPulse TraceGrid)
    await shell.navigateDesktop('monitors', 'page-monitors');
    expect(await page.locator('[data-testid^="monitor-card-"]').count()).toBeGreaterThan(0);
    await expect(monitors.root).not.toContainText('TraceGrid');

    // Competitors isolated
    await shell.navigateDesktop('competitors', 'page-competitors');
    await expect(competitors.summaryGrid).toContainText('ChartVortex');
    await expect(competitors.summaryGrid).not.toContainText('TraceGrid');

    // Signals isolated (positive MetricForge signals rendered, zero CloudPulse TraceGrid)
    await shell.navigateDesktop('triage', 'page-triage');
    expect(await page.locator('[data-testid^="signal-item-"]').count()).toBeGreaterThan(0);
    await expect(triage.signalList).toContainText('ChartVortex');
    await expect(triage.signalList).not.toContainText('TraceGrid');

    // Leads isolated (positive MetricForge leads rendered, zero CloudPulse TraceGrid)
    await shell.navigateDesktop('pipeline', 'page-pipeline');
    expect(await page.locator('[data-testid^="lead-card-"]').count()).toBeGreaterThan(0);
    await expect(pipeline.root).not.toContainText('TraceGrid');

    // Switch back to CloudPulse DevTools
    await shell.switchTenant('CloudPulse DevTools');
    await shell.navigateDesktop('overview', 'page-overview');
    expect(await overview.readCreditsRemaining()).toBe(250);
  });

  test('TC-UI-04: RBAC role switching enforces Viewer read-only and Analyst workspace lock without trapping user', async ({
    page,
  }) => {
    const shell = new AppShellPage(page);
    const monitors = new MonitorsPage(page);
    const triage = new TriagePage(page);
    const workspace = new WorkspacePage(page);

    await shell.goto('/');
    await expect(shell.roleReadonlyBanner).toBeHidden();

    // Viewer mode
    await shell.switchRole('Viewer');
    await expect(shell.roleReadonlyBanner).toBeVisible();
    await expect(shell.roleSwitcher).toBeEnabled();

    await shell.navigateDesktop('monitors', 'page-monitors');
    await expect(monitors.newMonitorBtn).toBeDisabled();
    const firstRunBtn = page.locator('[data-testid^="monitor-run-btn-"]').first();
    await expect(firstRunBtn).toBeDisabled();

    await shell.navigateDesktop('triage', 'page-triage');
    await expect(triage.runTriageBtn).toBeDisabled();

    await shell.navigateDesktop('pipeline', 'page-pipeline');
    const firstStageSelect = page.locator('[data-testid^="lead-stage-select-"]').first();
    await expect(firstStageSelect).toBeDisabled();

    await shell.navigateDesktop('workspace', 'page-workspace');
    await expect(workspace.settingsOwnerOnlyNotice).toBeVisible();
    await expect(workspace.settingsSaveBtn).toBeDisabled();
    await expect(workspace.allowHttpFeedSwitch).toBeDisabled();

    // Analyst mode (can mutate monitors/triage/pipeline, locked out of workspace settings)
    await shell.switchRole('Analyst');
    await expect(shell.roleReadonlyBanner).toBeHidden();
    await expect(workspace.settingsOwnerOnlyNotice).toBeVisible();
    await expect(workspace.settingsSaveBtn).toBeDisabled();
    await expect(workspace.allowHttpFeedSwitch).toBeDisabled();

    await shell.navigateDesktop('monitors', 'page-monitors');
    await expect(monitors.newMonitorBtn).toBeEnabled();

    await shell.navigateDesktop('triage', 'page-triage');
    await expect(triage.runTriageBtn).toBeEnabled();

    await shell.navigateDesktop('pipeline', 'page-pipeline');
    await expect(
      page.locator('[data-testid^="lead-stage-select-"]').first(),
    ).toBeEnabled();

    // Switch back to Owner
    await shell.switchRole('Owner');
    await shell.navigateDesktop('workspace', 'page-workspace');
    await expect(workspace.settingsOwnerOnlyNotice).toBeHidden();
    await expect(workspace.settingsSaveBtn).toBeEnabled();
    await expect(workspace.allowHttpFeedSwitch).toBeEnabled();
  });

  test('TC-UI-05: Create Reddit monitor, trigger manual run, and verify /api/jobs polling stops when idle', async ({
    page,
  }) => {
    const monitors = new MonitorsPage(page);
    await monitors.goto();

    const creditsBeforeRes = await page.request.get('/api/workspace/credits');
    const creditsBefore = (await creditsBeforeRes.json()) as { availableBalance: number };

    const monitorId = await monitors.createMonitor({
      name: 'E2E Reddit Buying Intent Watcher',
      sourceLabel: /Reddit \(3 cr\)/,
      keywords: 'opentelemetry, alert fatigue, tracegrid',
    });

    const card = monitors.monitorCard(monitorId);
    await expect(card).toContainText('3 cr');

    const jobId = await monitors.runMonitor(monitorId);
    await monitors.waitForJobStatus(jobId, 'Completed');

    const creditsAfterRes = await page.request.get('/api/workspace/credits');
    const creditsAfter = (await creditsAfterRes.json()) as { availableBalance: number };
    expect(creditsAfter.availableBalance).toBe(creditsBefore.availableBalance - 3);

    // Wait for the queue status indicator to confirm polling transitioned back to Idle
    await expect(monitors.root.getByText('Idle', { exact: true })).toBeVisible();

    // Deterministic idle-stop check (no waitForTimeout): wait for a /api/jobs poll request
    // across > 1.5x the 1500ms poll interval and assert none fires.
    let firedWhileIdle = false;
    try {
      await page.waitForRequest(
        (req) => req.url().includes('/api/jobs') && req.method() === 'GET',
        { timeout: 2400 },
      );
      firedWhileIdle = true;
    } catch {
      firedWhileIdle = false;
    }
    expect(firedWhileIdle, '/api/jobs polling must stop once queue is idle').toBe(false);
  });

  test('TC-UI-06: Cancel queued job (refund) & retry pre-seeded dead_letter job (paid new row)', async ({
    page,
  }) => {
    const monitors = new MonitorsPage(page);
    await monitors.goto();

    // Read monitors and pre-seeded dead_letter job using browser cookie jar
    const [monitorsRes, jobsRes, creditsStartRes] = await Promise.all([
      page.request.get('/api/monitors'),
      page.request.get('/api/jobs?status=dead_letter'),
      page.request.get('/api/workspace/credits'),
    ]);
    const monitorsBody = (await monitorsRes.json()) as {
      monitors: Array<{ id: string; source: string; creditCost: number }>;
    };
    const jobsBody = (await jobsRes.json()) as {
      jobs: Array<{ id: string; status: string; creditCost: number; retriedByJobId: string | null }>;
    };
    const creditsStart = (await creditsStartRes.json()) as { availableBalance: number };

    const targetMonitor = monitorsBody.monitors.find((m) => m.source !== 'http_feed');
    expect(targetMonitor, 'expected at least one non-http_feed monitor').toBeTruthy();
    const deadJob = jobsBody.jobs.find((j) => !j.retriedByJobId);
    expect(deadJob, 'expected pre-seeded retryable dead_letter job').toBeTruthy();

    // Enqueue via enqueue_only so the queued row never races the 250ms auto-drain timer
    const enqueueRes = await page.request.post(
      `/api/monitors/${targetMonitor!.id}/run?mode=enqueue_only`,
      { data: {} },
    );
    expect(enqueueRes.status()).toBe(201);
    const enqueueBody = (await enqueueRes.json()) as { job: { id: string; creditCost: number } };
    const queuedJobId = enqueueBody.job.id;

    // Reload monitors page to see both queued and dead_letter jobs
    await monitors.goto();
    await expect(monitors.jobRow(queuedJobId)).toBeVisible();
    await expect(monitors.jobCancelBtn(queuedJobId)).toBeVisible();

    // Cancel queued job -> refunded
    const cancelResPromise = page.waitForResponse(
      (res) =>
        res.url().includes(`/api/jobs/${queuedJobId}/cancel`) &&
        res.request().method() === 'POST' &&
        res.status() === 200,
    );
    await monitors.jobCancelBtn(queuedJobId).click();
    await cancelResPromise;
    await expect(monitors.jobRow(queuedJobId)).toContainText('Canceled');
    const cancelBanner = monitors.root.getByRole('status');
    await expect(cancelBanner).toBeVisible();
    await expect(cancelBanner).toContainText(/refunded \d+ credit/i);
    await expect(cancelBanner).not.toContainText(/\b(true|false)\b/i);

    const creditsAfterCancelRes = await page.request.get('/api/workspace/credits');
    const creditsAfterCancel = (await creditsAfterCancelRes.json()) as {
      availableBalance: number;
    };
    expect(creditsAfterCancel.availableBalance).toBe(creditsStart.availableBalance);

    // Retry pre-seeded dead_letter job -> creates new row, deducts fresh credits, disables button
    const retryBtn = monitors.jobRetryBtn(deadJob!.id);
    await expect(retryBtn).toBeEnabled();
    const retryResPromise = page.waitForResponse(
      (res) =>
        res.url().includes(`/api/jobs/${deadJob!.id}/retry`) &&
        res.request().method() === 'POST' &&
        res.status() === 201,
    );
    await retryBtn.click();
    const retryRes = await retryResPromise;
    const retryBody = (await retryRes.json()) as {
      job: { id: string; creditCost: number };
    };

    await expect(monitors.jobRow(retryBody.job.id)).toBeVisible();
    await expect(monitors.jobRetryBtn(deadJob!.id)).toBeDisabled();
    await expect(monitors.jobRetryBtn(deadJob!.id)).toContainText('Retried');

    const creditsAfterRetryRes = await page.request.get('/api/workspace/credits');
    const creditsAfterRetry = (await creditsAfterRetryRes.json()) as {
      availableBalance: number;
    };
    expect(creditsAfterRetry.availableBalance).toBe(
      creditsStart.availableBalance - retryBody.job.creditCost,
    );
  });

  test('TC-UI-07: Competitor Radar charts render with positive SVG bounds and deep-link to /triage', async ({
    page,
  }) => {
    const competitors = new CompetitorsPage(page);
    const triage = new TriagePage(page);

    await competitors.goto();
    await competitors.assertLoaded();
    await expect(competitors.competitorCard('tracegrid')).toBeVisible();

    await competitors.openCompetitorClusterInTriage('TraceGrid');
    await expect(triage.root).toContainText('Competitor: TraceGrid');
    const items = triage.signalList.locator('[data-testid^="signal-item-"]');
    const count = await items.count();
    expect(count).toBeGreaterThan(0);

    // Verify every rendered signal in the filtered list relates to TraceGrid
    const signalsRes = await page.request.get('/api/signals?competitor=TraceGrid');
    const signalsBody = (await signalsRes.json()) as {
      signals: Array<{ id: string; competitorMentions: string[] }>;
    };
    expect(signalsBody.signals.length).toBe(count);
    for (const sig of signalsBody.signals) {
      expect(
        sig.competitorMentions.some((c) => c.toLowerCase() === 'tracegrid'),
      ).toBe(true);
    }
  });

  test('TC-UI-08: Streaming AI Triage, external link safety, HITL confirmation reset & CRM promote', async ({
    page,
  }) => {
    const triage = new TriagePage(page);
    const pipeline = new PipelinePage(page);

    await triage.goto();
    const signalId = await triage.selectFirstUntriagedSignal();
    await triage.assertDetailExternalLinksSafe();

    await triage.runStreamingTriageAndWait();
    const scoreText = (await triage.intentScore.innerText()).trim();
    expect(Number.parseInt(scoreText, 10)).toBeGreaterThanOrEqual(0);
    expect(Number.parseInt(scoreText, 10)).toBeLessThanOrEqual(100);
    expect((await triage.painPoints.locator('li').count())).toBeGreaterThanOrEqual(2);

    // Initially approve button is disabled until checkbox checked
    await expect(triage.humanConfirmCheckbox).not.toBeChecked();
    await expect(triage.approveReplyBtn).toBeDisabled();

    // Check confirmation, then edit draft -> MUST automatically reset checkbox to false
    await triage.humanConfirmCheckbox.check();
    await expect(triage.humanConfirmCheckbox).toBeChecked();
    await expect(triage.approveReplyBtn).toBeEnabled();

    const originalDraft = await triage.draftTextarea.inputValue();
    await triage.draftTextarea.fill(`${originalDraft}\n\nHappy to share a short benchmark summary.`);
    await expect(triage.humanConfirmCheckbox).not.toBeChecked();
    await expect(triage.approveReplyBtn).toBeDisabled();

    // Re-check and approve/copy reply
    await triage.humanConfirmCheckbox.check();
    await expect(triage.approveReplyBtn).toBeEnabled();
    const waitApprove = page.waitForResponse(
      (res) =>
        res.url().includes(`/api/signals/${signalId}/approve-reply`) &&
        res.request().method() === 'POST' &&
        res.status() === 200,
    );
    await triage.approveReplyBtn.click();
    await waitApprove;
    await expect(triage.approvedBadge).toBeVisible();

    // Promote to CRM Pipeline
    const waitPromote = page.waitForResponse(
      (res) =>
        res.url().includes(`/api/signals/${signalId}/promote`) &&
        res.request().method() === 'POST' &&
        res.status() === 201,
    );
    await triage.promoteBtn.click();
    const promoteRes = await waitPromote;
    const promoteBody = (await promoteRes.json()) as { leadId: string };

    await pipeline.goto();
    await expect(pipeline.leadCard(promoteBody.leadId)).toBeVisible();
  });

  test('TC-UI-09: CRM Pipeline Kanban/Table toggle, stage transition, notes persistence, audit log & exports', async ({
    page,
  }) => {
    const pipeline = new PipelinePage(page);
    await pipeline.goto();

    const leadsRes = await page.request.get('/api/leads');
    const leadsBody = (await leadsRes.json()) as {
      leads: Array<{ id: string; stage: string; companyOrHandle: string }>;
    };
    const newLead = leadsBody.leads.find((l) => l.stage === 'New');
    expect(newLead, 'expected a seeded New lead').toBeTruthy();

    // Toggle Kanban <-> Table
    await pipeline.switchView('table');
    await expect(pipeline.leadStageSelect(newLead!.id)).toBeVisible();
    await pipeline.switchView('kanban');
    await expect(pipeline.column('New').getByTestId(`lead-card-${newLead!.id}`)).toBeVisible();

    // Valid transition New -> Qualified
    await pipeline.transitionLeadStage(newLead!.id, 'Qualified');

    // Open lead detail dialog, edit notes, save, inspect audit log
    const updatedNotes = 'E2E verified discovery call booked for Q1 evaluation.';
    await pipeline.openLeadDetail(newLead!.id);
    await pipeline.saveLeadNotes(newLead!.id, updatedNotes);
    await expect(pipeline.leadAuditLog).toContainText(/New.*→.*Qualified/);

    // Reload and verify notes persisted
    await pipeline.goto();
    await pipeline.openLeadDetail(newLead!.id);
    await expect(pipeline.leadNotesTextarea).toHaveValue(updatedNotes);
    await page.getByRole('button', { name: 'Close' }).first().click();

    // CSV & JSON real browser downloads
    const csvDownload = await pipeline.downloadExport('csv');
    expect(csvDownload.suggestedFilename()).toMatch(/\.csv$/i);
    const csvPath = await csvDownload.path();
    expect(csvPath).toBeTruthy();
    const csvContent = await fs.readFile(csvPath!, 'utf8');
    expect(csvContent.length).toBeGreaterThan(20);
    expect(csvContent).toContain('"companyOrHandle"');

    const jsonDownload = await pipeline.downloadExport('json');
    expect(jsonDownload.suggestedFilename()).toMatch(/\.json$/i);
    const jsonPath = await jsonDownload.path();
    expect(jsonPath).toBeTruthy();
    const jsonContent = await fs.readFile(jsonPath!, 'utf8');
    const parsed = JSON.parse(jsonContent) as { leads?: unknown[]; data?: unknown[] };
    const list = Array.isArray(parsed) ? parsed : (parsed.leads ?? parsed.data ?? []);
    expect(Array.isArray(list)).toBe(true);
    expect(list.length).toBeGreaterThan(0);
  });

  test('TC-UI-10: Workspace Owner guardrails persist across reload & append-only ledger reconciles', async ({
    page,
  }) => {
    const workspace = new WorkspacePage(page);
    await workspace.goto();

    await workspace.monthlyCapInput.fill('600');
    await workspace.perRunCapInput.fill('30');
    const initialSwitchState = await workspace.allowHttpFeedSwitch.getAttribute('aria-checked');
    if (initialSwitchState !== 'true') {
      await workspace.allowHttpFeedSwitch.click();
    }
    await workspace.saveSettings();

    // Reload and verify persistence
    await workspace.goto();
    await expect(workspace.monthlyCapInput).toHaveValue('600');
    await expect(workspace.perRunCapInput).toHaveValue('30');
    await expect(workspace.allowHttpFeedSwitch).toHaveAttribute('aria-checked', 'true');
    await expect(workspace.creditMonthlyProgress).toContainText('600');

    // Filter ledger entries and verify strict row-type inclusion/exclusion
    await workspace.filterLedger('reserve');
    const reserveRows = workspace.ledgerTable.locator('tbody tr');
    const reserveCount = await reserveRows.count();
    expect(reserveCount).toBeGreaterThanOrEqual(1);
    for (let i = 0; i < reserveCount; i += 1) {
      const typeCell = reserveRows.nth(i).locator('td').nth(1);
      await expect(typeCell).toHaveText('Reserve');
      await expect(typeCell).not.toContainText(/Grant|Commit|Refund/);
    }

    await workspace.filterLedger('refund');
    const refundRows = workspace.ledgerTable.locator('tbody tr');
    const refundCount = await refundRows.count();
    expect(refundCount).toBeGreaterThanOrEqual(1);
    for (let i = 0; i < refundCount; i += 1) {
      const typeCell = refundRows.nth(i).locator('td').nth(1);
      await expect(typeCell).toHaveText('Refund');
      await expect(typeCell).not.toContainText(/Grant|Reserve|Commit/);
    }

    await workspace.filterLedger('all');

    // Reconcile balance against ledger API summary
    const [creditsRes, ledgerRes] = await Promise.all([
      page.request.get('/api/workspace/credits'),
      page.request.get('/api/workspace/ledger'),
    ]);
    const credits = (await creditsRes.json()) as { availableBalance: number };
    const ledger = (await ledgerRes.json()) as {
      reconciliation: { availableMatches: boolean; reservedMatches: boolean };
    };
    expect(ledger.reconciliation.availableMatches).toBe(true);
    expect(ledger.reconciliation.reservedMatches).toBe(true);
    const displayedBalance = Number.parseInt(
      (await workspace.creditBalanceValue.innerText()).replace(/[^0-9-]/g, ''),
      10,
    );
    expect(displayedBalance).toBe(credits.availableBalance);
  });

  test('TC-UI-11: BYOK key lives strictly in browser tab memory (zero Web Storage, cookie, URL, IndexedDB)', async ({
    page,
  }) => {
    const shell = new AppShellPage(page);
    const workspace = new WorkspacePage(page);
    const synthKey = 'sk-test-ui-9999';

    await workspace.goto();
    await expect(workspace.byokApiKeyInput).toHaveAttribute('type', 'password');
    await expect(workspace.byokApiKeyInput).toHaveAttribute('autocomplete', 'off');
    await expect(workspace.byokApiKeyInput).toHaveAttribute('spellcheck', 'false');

    await workspace.byokApiKeyInput.fill(synthKey);
    await workspace.byokSaveBtn.click();
    await expect(shell.byokStatusBadge).toContainText('BYOK Active');

    // Verify ZERO occurrences across localStorage, sessionStorage, document.cookie, location.href, and IndexedDB
    const storageReport = await page.evaluate(async (needle) => {
      const dumpStorage = (storage: Storage) =>
        Array.from({ length: storage.length }, (_, i) => {
          const k = storage.key(i) ?? '';
          return `${k}=${storage.getItem(k) ?? ''}`;
        }).join('\n');

      const ls = dumpStorage(window.localStorage);
      const ss = dumpStorage(window.sessionStorage);
      const cookie = document.cookie;
      const href = window.location.href;
      let idbSummary = '';
      if (typeof indexedDB !== 'undefined' && typeof indexedDB.databases === 'function') {
        const dbs = await indexedDB.databases();
        idbSummary = JSON.stringify(dbs);
      }

      return {
        inLocalStorage: ls.includes(needle),
        inSessionStorage: ss.includes(needle),
        inCookie: cookie.includes(needle),
        inHref: href.includes(needle),
        inIndexedDbNames: idbSummary.includes(needle),
      };
    }, synthKey);

    expect(storageReport).toEqual({
      inLocalStorage: false,
      inSessionStorage: false,
      inCookie: false,
      inHref: false,
      inIndexedDbNames: false,
    });

    // Reload tab -> BYOK key must be cleared and reset to Zero-Key
    await workspace.goto();
    await expect(shell.byokStatusBadge).toContainText('Zero-Key');
    await expect(workspace.byokApiKeyInput).toHaveValue('');
  });

  test('TC-UI-12: Dark theme persists across reload and Reset Demo restores baseline state', async ({
    page,
  }) => {
    const shell = new AppShellPage(page);
    const overview = new OverviewPage(page);
    const monitors = new MonitorsPage(page);
    const workspace = new WorkspacePage(page);

    await overview.goto();
    const [baselineOverviewRes, baselineMonitorsRes, baselineLeadsRes] = await Promise.all([
      page.request.get('/api/overview'),
      page.request.get('/api/monitors'),
      page.request.get('/api/leads'),
    ]);
    const baselineOverview = (await baselineOverviewRes.json()) as {
      activeSignals: number;
      qualifiedLeads: number;
      creditsRemaining: number;
      queueHealth: { total: number };
    };
    const baselineMonitorCount = (
      (await baselineMonitorsRes.json()) as { monitors: unknown[] }
    ).monitors.length;
    const baselineLeadCount = (
      (await baselineLeadsRes.json()) as { leads: unknown[] }
    ).leads.length;
    expect(baselineOverview.creditsRemaining).toBe(250);

    // Actually mutate CloudPulse state: create a monitor, run it (deducts 3 cr, adds job), and create a manual lead
    await shell.navigateDesktop('monitors', 'page-monitors');
    const createdMonitorId = await monitors.createMonitor({
      name: 'Pre-Reset Temporary Monitor',
      sourceLabel: /Reddit \(3 cr\)/,
      keywords: 'temporary, reset-check',
    });
    const createdJobId = await monitors.runMonitor(createdMonitorId);
    await monitors.waitForJobStatus(createdJobId, 'Completed');

    const extraLeadRes = await page.request.post('/api/leads', {
      data: {
        companyOrHandle: 'TempResetCorp',
        title: 'Temporary lead removed by Reset Demo',
        stage: 'Qualified',
      },
    });
    expect(extraLeadRes.status()).toBe(201);

    // Confirm CloudPulse state genuinely diverged from baseline before reset
    const [mutatedOverviewRes, mutatedMonitorsRes, mutatedLeadsRes] = await Promise.all([
      page.request.get('/api/overview'),
      page.request.get('/api/monitors'),
      page.request.get('/api/leads'),
    ]);
    const mutatedOverview = (await mutatedOverviewRes.json()) as {
      creditsRemaining: number;
      qualifiedLeads: number;
      queueHealth: { total: number };
    };
    expect(mutatedOverview.creditsRemaining).toBeLessThan(250);
    expect(mutatedOverview.queueHealth.total).toBeGreaterThan(baselineOverview.queueHealth.total);
    expect(
      ((await mutatedMonitorsRes.json()) as { monitors: unknown[] }).monitors.length,
    ).toBe(baselineMonitorCount + 1);
    expect(
      ((await mutatedLeadsRes.json()) as { leads: unknown[] }).leads.length,
    ).toBe(baselineLeadCount + 1);

    // Mutate theme, tenant, role, and MetricForge settings
    await shell.setTheme('dark');
    await shell.switchTenant('MetricForge Analytics');
    await shell.navigateDesktop('workspace', 'page-workspace');
    await workspace.monthlyCapInput.fill('450');
    await workspace.saveSettings();
    await shell.switchRole('Analyst');

    // Reload and verify Dark mode persists across all 6 routes with zero runtime/hydration errors
    const collector = createRuntimeErrorCollector(page);
    try {
      await page.reload({ waitUntil: 'domcontentloaded' });
      await expect(workspace.root).toBeVisible();
      expect(await shell.isDarkTheme(), 'html.dark must persist across reload').toBe(true);

      for (const route of APP_ROUTES) {
        await shell.navigateDesktop(route.key, route.rootTestId);
        expect(await shell.isDarkTheme()).toBe(true);
        if (route.key === 'overview') {
          await overview.assertLoaded();
        }
        collector.assertClean(`Dark mode reload ${route.path}`);
      }
    } finally {
      collector.dispose();
    }

    // Trigger Reset Demo from MetricForge + Analyst
    await shell.resetDemoViaShell();

    // Verify CloudPulse baseline fully restored (credits, monitors, signals, leads, jobs, tenant, role)
    const [afterOverviewRes, afterMonitorsRes, afterLeadsRes, sessionRes] = await Promise.all([
      page.request.get('/api/overview'),
      page.request.get('/api/monitors'),
      page.request.get('/api/leads'),
      page.request.get('/api/session'),
    ]);
    const afterOverview = (await afterOverviewRes.json()) as {
      activeSignals: number;
      qualifiedLeads: number;
      creditsRemaining: number;
      queueHealth: { total: number };
    };
    expect(afterOverview.creditsRemaining).toBe(250);
    expect(afterOverview.activeSignals).toBe(baselineOverview.activeSignals);
    expect(afterOverview.qualifiedLeads).toBe(baselineOverview.qualifiedLeads);
    expect(afterOverview.queueHealth.total).toBe(baselineOverview.queueHealth.total);
    expect(
      ((await afterMonitorsRes.json()) as { monitors: unknown[] }).monitors.length,
    ).toBe(baselineMonitorCount);
    const afterLeadsBody = (await afterLeadsRes.json()) as {
      leads: Array<{ companyOrHandle: string }>;
    };
    expect(afterLeadsBody.leads.length).toBe(baselineLeadCount);
    expect(afterLeadsBody.leads.some((l) => l.companyOrHandle === 'TempResetCorp')).toBe(false);

    const sessionBody = (await sessionRes.json()) as {
      activeTenantId: string;
      activeRole: string;
    };
    expect(sessionBody.activeTenantId).toBe('tenant_cloudpulse');
    expect(sessionBody.activeRole).toBe('Owner');

    // Verify MetricForge monthlyCreditCap was also restored from 450 back to baseline 300
    await shell.switchTenant('MetricForge Analytics');
    const mfCreditsAfter = (await (
      await page.request.get('/api/workspace/credits')
    ).json()) as { monthlyCreditCap: number };
    expect(mfCreditsAfter.monthlyCreditCap).toBe(300);

    // Cleanly revert tenant & light mode
    await shell.switchTenant('CloudPulse DevTools');
    await shell.setTheme('light');
  });
});
