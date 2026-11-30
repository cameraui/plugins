import { setTimeout as sleep } from 'node:timers/promises';
import { isSignInRefusal, ProtectAuthError, ProtectClient } from 'unifi-protect';

import type { LoggerService } from '@camera.ui/sdk';
import type { ConnectionTransition, ProtectLogging, ProtectResponse, RawPacket, Transport, TypedEvent } from 'unifi-protect';
import type { StorageValues } from './types.js';

export interface ConsoleHandlers {
  connected(client: ProtectClient): Promise<void>;
  packet(raw: RawPacket): void;
  event(event: TypedEvent): void;
  connection(transition: ConnectionTransition): void;
}

export type HttpMethod = 'GET' | 'POST' | 'PATCH';

const RETRY_DELAYS_MS = [5_000, 15_000, 30_000, 60_000, 120_000, 300_000];

const CONSOLE_REFUSALS = new Set([
  'AUTHENTICATION_FAILED_NO_INTERNET',
  'AUTHENTICATION_FAILED_NTP_OUT_OF_SYNC',
  'AUTHENTICATION_FAILED_REACH_UI_DOMAIN',
  'AUTHENTICATION_FAILED_DIRECTORY_UNREACHABLE_LDAP',
]);

export async function sendRequest(transport: Transport, host: string, path: string, method: HttpMethod, payload?: object): Promise<ProtectResponse> {
  const body = method === 'GET' ? {} : { body: JSON.stringify(payload ?? {}), headers: { 'content-type': 'application/json' } };
  return (await transport.send(`https://${host}/proxy/protect${path}`, { method, ...body })).ensureOk();
}

export class ProtectConsole {
  public client?: ProtectClient;

  private readonly abort = new AbortController();
  private subscriptions: Disposable[] = [];

  constructor(
    private readonly settings: StorageValues,
    private readonly logger: LoggerService,
    private readonly handlers: ConsoleHandlers,
  ) {}

  public get host(): string {
    return this.settings.host;
  }

  public request(path: string, method: HttpMethod, payload?: object): Promise<ProtectResponse> {
    if (!this.client) throw new Error('Not connected to UniFi Protect');
    return sendRequest(this.client.transport, this.host, path, method, payload);
  }

  public async start(): Promise<void> {
    const error = await this.attempt();
    if (error && !isLoginError(error)) this.retry(error);
  }

  public async stop(): Promise<void> {
    this.abort.abort();
    this.subscriptions.forEach((subscription) => subscription[Symbol.dispose]());
    this.subscriptions = [];
    const client = this.client;
    this.client = undefined;
    await client?.[Symbol.asyncDispose]();
  }

  private async attempt(): Promise<Error | undefined> {
    let client: ProtectClient;
    try {
      client = await ProtectClient.connect({ ...this.settings, verifyTls: false, signal: this.abort.signal, log: this.libraryLog() });
    } catch (error) {
      if (this.abort.signal.aborted) return;
      if (isLoginError(error)) {
        this.logger.error(`Login to UniFi Protect at ${this.host} failed: ${error.message}`);
      }
      return error;
    }

    if (this.abort.signal.aborted) {
      await client[Symbol.asyncDispose]();
      return;
    }
    this.client = client;
    this.subscriptions = [
      client.on('rawPacket', (raw) => this.handlers.packet(raw)),
      client.on('packet', (event) => this.handlers.event(event)),
      client.connection.on('stateChanged', (transition) => this.handlers.connection(transition)),
    ];
    this.logger.log(`Connected to ${client.controllerName ?? this.host}`);
    await this.handlers.connected(client);
  }

  private async retry(error: Error): Promise<void> {
    for (let attempt = 0; !this.abort.signal.aborted; attempt++) {
      const delay = RETRY_DELAYS_MS[Math.min(attempt, RETRY_DELAYS_MS.length - 1)];
      this.logger.warn(`UniFi Protect at ${this.host} is not reachable (${error.message}), next try in ${delay / 1000} s`);
      try {
        await sleep(delay, undefined, { signal: this.abort.signal });
      } catch {
        return;
      }
      const next = await this.attempt();
      if (!next || isLoginError(next)) return;
      error = next;
    }
  }

  private libraryLog(): ProtectLogging {
    return {
      debug: (message, ...parameters) => this.logger.debug(message, ...parameters),
      info: (message, ...parameters) => this.logger.debug(message, ...parameters),
      warn: (message, ...parameters) => this.logger.warn(message, ...parameters),
      error: (message, ...parameters) => this.logger.error(message, ...parameters),
    };
  }
}

function isLoginError(error: unknown): boolean {
  return isSignInRefusal(error) && !(error instanceof ProtectAuthError && CONSOLE_REFUSALS.has(error.signInReason?.code ?? ''));
}
