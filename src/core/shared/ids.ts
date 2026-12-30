import crypto from 'node:crypto';

export type IdPrefix =
  | 'res'
  | 'led'
  | 'mon'
  | 'job'
  | 'sig'
  | 'tri'
  | 'lead'
  | 'aud'
  | 'rl'
  | 'treq'
  | 'req'
  | 'tenant'
  | 'mem-worker';

export function createId(prefix: IdPrefix): string {
  return `${prefix}_${crypto.randomUUID().replace(/-/g, '')}`;
}
