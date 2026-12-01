import { setTimeout as sleep } from 'node:timers/promises';

import { AudioSensor, DoorbellTrigger, MotionSensor, ObjectSensor } from '@camera.ui/sdk';

import { fetchEventImage, NestApiError } from './nest/api.js';
import { deviceIdOf, hasTrait, NestEventType, NestTrait, streamProtocolsOf } from './nest/types.js';

import type { BoundingBox, CameraDevice, DeviceStorage, SnapshotInterface, StreamingInterface } from '@camera.ui/sdk';
import type { NestApi } from './nest/api.js';
import type { NestDevice, NestEvent, NestEventMessage } from './nest/types.js';
import type { NestConfig } from './types.js';

const MOTION_HOLD_MS = 30_000;
const SOUND_HOLD_MS = 10_000;
const IMAGE_FRESH_MS = 60_000;
const IMAGE_WAIT_MS = 5_000;
const IMAGE_LIMIT = 5;
const IMAGE_WINDOW_MS = 60_000;
const SESSION_MEMORY = 50;
const FULL_FRAME: BoundingBox = { x: 0, y: 0, width: 1, height: 1 };

class CameraDeviceImplementations implements StreamingInterface, SnapshotInterface {
  constructor(private camera: Camera) {}

  async streamUrl(_sourceId: string): Promise<string> {
    return this.camera.streamUrl();
  }

  async snapshot(_sourceId: string, _forceNew?: boolean): Promise<ArrayBuffer | undefined> {
    return this.camera.eventImage();
  }
}

class Hold {
  private timer?: NodeJS.Timeout;

  constructor(
    private readonly ms: number,
    private readonly report: (active: boolean) => void,
  ) {}

  public pulse(): void {
    if (!this.timer) this.report(true);
    clearTimeout(this.timer);
    this.timer = setTimeout(() => {
      this.timer = undefined;
      this.report(false);
    }, this.ms);
  }

  public clear(): void {
    if (!this.timer) return;
    clearTimeout(this.timer);
    this.timer = undefined;
    this.report(false);
  }
}

export class Camera {
  private motion?: Hold;
  private person?: Hold;
  private sound?: Hold;
  private doorbell?: DoorbellTrigger;
  private image?: { data: ArrayBuffer; at: number };
  private imageSessions = new Set<string>();
  private chimeSessions = new Set<string>();
  private imageRequests: number[] = [];
  private imagesUnsupported = false;

  constructor(
    public readonly cameraDevice: CameraDevice,
    private readonly storage: DeviceStorage<NestConfig>,
    private device: NestDevice,
    private readonly client: () => NestApi | undefined,
  ) {}

  public async initialize(): Promise<void> {
    await this.cameraDevice.implement(new CameraDeviceImplementations(this));
    this.cameraDevice.connect();
    try {
      await this.addSensors();
    } catch (error: any) {
      this.cameraDevice.logger.error(`Could not add the sensors: ${error.message}`);
    }
  }

  public update(device: NestDevice): void {
    this.device = device;
  }

  public stop(): void {
    this.motion?.clear();
    this.person?.clear();
    this.sound?.clear();
  }

  public streamUrl(): string {
    const { projectId = '', clientId = '', clientSecret = '', refreshToken = '' } = this.storage.values;
    const query = new URLSearchParams({
      client_id: clientId,
      client_secret: clientSecret,
      refresh_token: refreshToken,
      project_id: projectId,
      device_id: deviceIdOf(this.device),
      protocols: streamProtocolsOf(this.device).join(','),
    });
    return `nest:?${query}`;
  }

  public eventImage(): ArrayBuffer | undefined {
    if (this.image && Date.now() - this.image.at < IMAGE_FRESH_MS) return this.image.data;
    return undefined;
  }

  public async onEvents(message: NestEventMessage): Promise<void> {
    const events = message.resourceUpdate?.events;
    if (!events) return;

    const types = Object.keys(events).map((type) => type.split('.').pop());
    this.cameraDevice.logger.debug(`Nest event ${types.join(', ')} (${message.eventThreadState ?? 'single'}) from ${message.timestamp}`);
    if (message.eventThreadState === 'ENDED') return;

    const chime = events[NestEventType.Chime];
    const imageEvent = chime ?? events[NestEventType.Person] ?? events[NestEventType.Motion] ?? events[NestEventType.Sound];
    if (imageEvent) await this.loadImage(imageEvent);

    if (events[NestEventType.Motion] || events[NestEventType.Person]) this.motion?.pulse();
    if (events[NestEventType.Person]) this.person?.pulse();
    if (events[NestEventType.Sound]) this.sound?.pulse();
    if (chime && remember(this.chimeSessions, chime.eventSessionId)) this.doorbell?.trigger();
  }

  private async addSensors(): Promise<void> {
    if (hasTrait(this.device, NestTrait.Motion)) {
      const sensor = new MotionSensor('Nest Motion');
      await this.cameraDevice.addSensor(sensor);
      this.motion = new Hold(MOTION_HOLD_MS, (active) => sensor.reportDetections(active));
    }
    if (hasTrait(this.device, NestTrait.Person)) {
      const sensor = new ObjectSensor('Nest Person');
      await this.cameraDevice.addSensor(sensor);
      this.person = new Hold(MOTION_HOLD_MS, (active) => {
        sensor.reportDetections(active, active ? [{ label: 'person', confidence: 1, box: FULL_FRAME }] : []);
      });
    }
    if (hasTrait(this.device, NestTrait.Sound)) {
      const sensor = new AudioSensor('Nest Sound');
      await this.cameraDevice.addSensor(sensor);
      this.sound = new Hold(SOUND_HOLD_MS, (active) => sensor.reportDetections(active));
    }
    if (hasTrait(this.device, NestTrait.Chime)) {
      this.doorbell = new DoorbellTrigger('Nest Doorbell');
      await this.cameraDevice.addSensor(this.doorbell);
    }
  }

  private async loadImage(event: NestEvent): Promise<void> {
    const client = this.client();
    if (!client || !event.eventId || this.imagesUnsupported || !hasTrait(this.device, NestTrait.EventImage)) return;
    const now = Date.now();
    this.imageRequests = this.imageRequests.filter((at) => now - at < IMAGE_WINDOW_MS);
    if (this.imageRequests.length >= IMAGE_LIMIT || !remember(this.imageSessions, event.eventSessionId)) return;
    this.imageRequests.push(now);

    const loading = this.fetchImage(client, event.eventId).then(
      (data) => {
        this.image = { data, at: Date.now() };
      },
      (error: Error) => this.onImageError(error),
    );
    await Promise.race([loading, sleep(IMAGE_WAIT_MS)]);
  }

  private async fetchImage(client: NestApi, eventId: string): Promise<ArrayBuffer> {
    const { url, token } = await client.generateImage(deviceIdOf(this.device), eventId);
    return fetchEventImage(url, token);
  }

  private onImageError(error: Error): void {
    if (error instanceof NestApiError && error.reason === 'INVALID_ARGUMENT') {
      this.imagesUnsupported = true;
      this.cameraDevice.logger.warn(`Google gives no event images for this camera (${error.message}), snapshots come from the stream`);
      return;
    }
    this.cameraDevice.logger.warn(`Could not load the event image: ${error.message}`);
  }
}

function remember(seen: Set<string>, key: string): boolean {
  if (seen.has(key)) return false;
  seen.add(key);
  if (seen.size > SESSION_MEMORY) seen.delete(seen.values().next().value!);
  return true;
}
