import { setTimeout as sleep } from 'node:timers/promises';

import { NestApiError } from './api.js';

import type { LoggerService } from '@camera.ui/sdk';
import type { NestApi } from './api.js';
import type { NestEventMessage } from './types.js';

const PUBSUB_URL = 'https://pubsub.googleapis.com/v1';
const SDM_PUBLISHER = 'group:sdm-publisher@googlegroups.com';
const PUBLISHER_ROLE = 'roles/pubsub.publisher';
const BACKLOG = '600s';
const MAX_MESSAGES = 50;
const PULL_TIMEOUT_MS = 90_000;
const MIN_PULL_MS = 2_000;
const RETRY_MIN_MS = 10_000;
const RETRY_MAX_MS = 600_000;

interface ReceivedMessage {
  ackId: string;
  message: { data?: string };
}

export function isTopicName(name: string): boolean {
  return /^projects\/[^/]+\/topics\/[^/]+$/.test(name);
}

export class PubSub {
  constructor(private readonly api: NestApi) {}

  public async ensureTopic(topic: string): Promise<void> {
    await ignoreStatus(this.api.request(`${PUBSUB_URL}/${topic}`, { method: 'PUT', body: {} }), 409);

    const policy = await this.api.request(`${PUBSUB_URL}/${topic}:getIamPolicy`);
    const bindings: { role: string; members?: string[] }[] = policy.bindings ?? [];
    const publisher = bindings.find((binding) => binding.role === PUBLISHER_ROLE);
    if (publisher?.members?.includes(SDM_PUBLISHER)) return;

    if (publisher) publisher.members = [...(publisher.members ?? []), SDM_PUBLISHER];
    else bindings.push({ role: PUBLISHER_ROLE, members: [SDM_PUBLISHER] });
    await this.api.request(`${PUBSUB_URL}/${topic}:setIamPolicy`, { method: 'POST', body: { policy: { ...policy, bindings } } });
  }

  public async ensureSubscription(subscription: string, topic: string): Promise<boolean> {
    try {
      await this.api.request(`${PUBSUB_URL}/${subscription}`, { method: 'PUT', body: { topic, messageRetentionDuration: BACKLOG } });
      return true;
    } catch (error) {
      if (error instanceof NestApiError && error.status === 409) return false;
      throw error;
    }
  }

  public async deleteSubscription(subscription: string): Promise<void> {
    await ignoreStatus(this.api.request(`${PUBSUB_URL}/${subscription}`, { method: 'DELETE' }), 404);
  }

  public async pull(subscription: string, signal: AbortSignal): Promise<ReceivedMessage[]> {
    const body = await this.api.request(`${PUBSUB_URL}/${subscription}:pull`, {
      method: 'POST',
      body: { maxMessages: MAX_MESSAGES },
      signal: AbortSignal.any([signal, AbortSignal.timeout(PULL_TIMEOUT_MS)]),
    });
    return (body.receivedMessages as ReceivedMessage[] | undefined) ?? [];
  }

  public async acknowledge(subscription: string, ackIds: string[]): Promise<void> {
    await this.api.request(`${PUBSUB_URL}/${subscription}:acknowledge`, { method: 'POST', body: { ackIds } });
  }
}

export class EventStream {
  private controller = new AbortController();

  constructor(
    private readonly pubsub: PubSub,
    public readonly topic: string,
    private readonly subscription: string,
    private readonly logger: LoggerService,
    private readonly prepare: () => Promise<void>,
    private readonly onMessage: (message: NestEventMessage) => void,
  ) {}

  public start(): void {
    this.run(this.controller.signal);
  }

  public stop(): void {
    this.controller.abort();
  }

  private async run(signal: AbortSignal): Promise<void> {
    let prepared = false;
    let delay = RETRY_MIN_MS;

    while (!signal.aborted) {
      try {
        if (!prepared) {
          await this.prepare();
          prepared = true;
        }

        const started = Date.now();
        const received = await this.pubsub.pull(this.subscription, signal);
        delay = RETRY_MIN_MS;

        if (received.length) {
          // events are only useful right away, a redelivery later would trigger them late
          await this.pubsub.acknowledge(
            this.subscription,
            received.map((item) => item.ackId),
          );
          parseMessages(received).forEach((message) => this.onMessage(message));
        } else if (Date.now() - started < MIN_PULL_MS) {
          await sleep(MIN_PULL_MS, undefined, { signal });
        }
      } catch (error: any) {
        if (signal.aborted) return;

        if (error instanceof NestApiError && error.status === 404) prepared = false;
        this.logger.error(`Could not read Nest events: ${error.message}. ${eventsHint(error)}Next try in ${Math.round(delay / 1000)} s.`);

        try {
          await sleep(delay, undefined, { signal });
        } catch {
          return;
        }
        delay = Math.min(delay * 1.5, RETRY_MAX_MS);
      }
    }
  }
}

function parseMessages(received: ReceivedMessage[]): NestEventMessage[] {
  const messages: NestEventMessage[] = [];
  for (const { message } of received) {
    if (!message.data) continue;
    try {
      messages.push(JSON.parse(Buffer.from(message.data, 'base64').toString('utf8')) as NestEventMessage);
    } catch {
      // not an sdm event
    }
  }
  // pub/sub keeps no order
  return messages.sort((a, b) => Date.parse(a.timestamp) - Date.parse(b.timestamp));
}

function eventsHint(error: unknown): string {
  if (!(error instanceof NestApiError)) return '';
  if (error.status === 403) {
    return 'Sign in with Google again so the plugin may use Pub/Sub, and check that the Cloud Pub/Sub API is enabled in your Google Cloud project. ';
  }
  if (error.status === 404) return 'Check the Cloud project ID and the Pub/Sub topic in the plugin settings. ';
  return '';
}

async function ignoreStatus(request: Promise<unknown>, status: number): Promise<void> {
  try {
    await request;
  } catch (error) {
    if (!(error instanceof NestApiError) || error.status !== status) throw error;
  }
}
