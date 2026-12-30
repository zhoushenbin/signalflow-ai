import { sanitizeText, sanitizeValue } from './sanitizer';

export type LogLevel = 'debug' | 'info' | 'warn' | 'error';

export interface LoggerOptions {
  level?: LogLevel;
  component?: string;
  secrets?: ReadonlyArray<string | undefined>;
  sink?: (line: string, level: LogLevel) => void;
}

export interface LogEntry {
  timestamp: string;
  level: LogLevel;
  component: string;
  message: string;
  meta?: unknown;
}

export interface Logger {
  debug(
    message: string,
    meta?: unknown,
    secrets?: ReadonlyArray<string | undefined>,
  ): void;
  info(
    message: string,
    meta?: unknown,
    secrets?: ReadonlyArray<string | undefined>,
  ): void;
  warn(
    message: string,
    meta?: unknown,
    secrets?: ReadonlyArray<string | undefined>,
  ): void;
  error(
    message: string,
    meta?: unknown,
    secrets?: ReadonlyArray<string | undefined>,
  ): void;
  child(component: string, secrets?: ReadonlyArray<string | undefined>): Logger;
}

const LEVEL_WEIGHT: Record<LogLevel, number> = {
  debug: 10,
  info: 20,
  warn: 30,
  error: 40,
};

function defaultSink(line: string, level: LogLevel): void {
  if (level === 'error') {
    process.stderr.write(`${line}\n`);
  } else {
    process.stdout.write(`${line}\n`);
  }
}

export function createLogger(options: LoggerOptions = {}): Logger {
  const minLevel = options.level ?? 'info';
  const component = options.component ?? 'signalflow';
  const baseSecrets = options.secrets ?? [];
  const sink = options.sink ?? defaultSink;

  function emit(
    level: LogLevel,
    message: string,
    meta?: unknown,
    extraSecrets: ReadonlyArray<string | undefined> = [],
  ): void {
    if (LEVEL_WEIGHT[level] < LEVEL_WEIGHT[minLevel]) {
      return;
    }
    const allSecrets =
      extraSecrets.length > 0 ? [...baseSecrets, ...extraSecrets] : baseSecrets;
    const entry: LogEntry = {
      timestamp: new Date().toISOString(),
      level,
      component,
      message: sanitizeText(message, allSecrets),
    };
    if (meta !== undefined) {
      entry.meta = sanitizeValue(meta, { secrets: allSecrets, maxDepth: 5 });
    }
    sink(JSON.stringify(entry), level);
  }

  return {
    debug: (message, meta, secrets) => emit('debug', message, meta, secrets),
    info: (message, meta, secrets) => emit('info', message, meta, secrets),
    warn: (message, meta, secrets) => emit('warn', message, meta, secrets),
    error: (message, meta, secrets) => emit('error', message, meta, secrets),
    child: (childComponent, childSecrets = []) =>
      createLogger({
        level: minLevel,
        component: `${component}:${childComponent}`,
        secrets: [...baseSecrets, ...childSecrets],
        sink,
      }),
  };
}

export const logger = createLogger({ component: 'signalflow' });
