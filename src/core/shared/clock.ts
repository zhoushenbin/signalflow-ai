export interface Clock {
  now(): Date;
}

export class SystemClock implements Clock {
  now(): Date {
    return new Date();
  }
}

export class FakeClock implements Clock {
  private currentMs: number;

  constructor(initial: Date | string | number = '2026-12-30T12:00:00.000Z') {
    this.currentMs =
      initial instanceof Date ? initial.getTime() : new Date(initial).getTime();
    if (!Number.isFinite(this.currentMs)) {
      throw new Error('FakeClock received an invalid initial timestamp.');
    }
  }

  now(): Date {
    return new Date(this.currentMs);
  }

  set(next: Date | string | number): void {
    const ms = next instanceof Date ? next.getTime() : new Date(next).getTime();
    if (!Number.isFinite(ms)) {
      throw new Error('FakeClock.set received an invalid timestamp.');
    }
    this.currentMs = ms;
  }

  advanceMs(ms: number): void {
    if (!Number.isFinite(ms)) {
      throw new Error('FakeClock.advanceMs requires a finite number.');
    }
    this.currentMs += ms;
  }

  advanceMinutes(minutes: number): void {
    this.advanceMs(minutes * 60_000);
  }

  advanceDays(days: number): void {
    this.advanceMs(days * 86_400_000);
  }
}

export function formatUtcMonthPeriod(date: Date): string {
  const year = date.getUTCFullYear();
  const month = String(date.getUTCMonth() + 1).padStart(2, '0');
  return `${year}-${month}`;
}
