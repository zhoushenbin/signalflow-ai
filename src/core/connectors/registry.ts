import type { SignalSource } from '../shared/domain-types';
import { createDemoConnectors } from './demo-connectors';
import {
  createHttpFeedConnector,
  type HttpFeedConnectorOptions,
} from './http-feed';
import type { SignalConnector } from './types';

export class ConnectorRegistry {
  private readonly connectors = new Map<SignalSource, SignalConnector>();

  register(connector: SignalConnector): void {
    this.connectors.set(connector.source, connector);
  }

  get(source: SignalSource): SignalConnector | undefined {
    return this.connectors.get(source);
  }

  has(source: SignalSource): boolean {
    return this.connectors.has(source);
  }

  listSources(): SignalSource[] {
    return Array.from(this.connectors.keys());
  }
}

export interface DefaultConnectorRegistryOptions {
  httpFeedOptions?: HttpFeedConnectorOptions;
}

export function createDefaultConnectorRegistry(
  options: DefaultConnectorRegistryOptions = {},
): ConnectorRegistry {
  const registry = new ConnectorRegistry();
  for (const connector of createDemoConnectors()) {
    registry.register(connector);
  }
  registry.register(createHttpFeedConnector(options.httpFeedOptions));
  return registry;
}
