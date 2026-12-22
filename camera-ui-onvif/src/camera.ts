import {
  categorizeClassType,
  categorizeEvent,
  extractTopicPaths,
  getAllSupportedDetectionTypes,
  getSupportedDetectionTypes,
  Onvif,
  parseAudioEvent,
  parseDetectionEvent,
  parseMotionEvent,
} from '@seydx/onvif';
import { OnvifAudioSensor, OnvifFaceSensor, OnvifMotionSensor, OnvifObjectSensor, OnvifPTZSensor } from './sensors/index.js';

import type { CameraDevice, DeviceStorage, FormSubmitResponse, LoggerService } from '@camera.ui/sdk';
import type { EventCategory, EventProperties, MotionEventData, NotificationMessage } from '@seydx/onvif';

export interface OnvifStorageValues {
  username: string;
  password: string;
  url: string;
}

const RETRY_INTERVAL_MS = 10_000;
const CONNECT_FEEDBACK_MS = 15_000;
const DEVICE_SERVICE_PATH = '/onvif/device_service';

interface OnvifCapabilities {
  hasPTZ: boolean;
  hasEvents: boolean;
  eventProperties?: EventProperties;
  advertisedTypes: EventCategory[];
}

interface OnvifEndpoint {
  hostname: string;
  port: number;
  path: string;
  useSecure: boolean;
}

export function onvifEndpoint(url: string): OnvifEndpoint {
  const normalizedUrl = String(url ?? '').trim();

  let parsed: URL;
  try {
    parsed = new URL(normalizedUrl.includes('://') ? normalizedUrl : `http://${normalizedUrl}`);
  } catch {
    const redacted = normalizedUrl.replace(/\/\/[^@/]*@/, '//***@');
    throw new Error(`Invalid ONVIF device URL (type ${typeof url}): "${redacted}", expected e.g. http://192.168.1.100:8000`);
  }

  const useSecure = parsed.protocol === 'https:';
  return {
    hostname: parsed.hostname,
    port: parsed.port ? Number(parsed.port) : useSecure ? 443 : 80,
    path: parsed.pathname === '/' ? DEVICE_SERVICE_PATH : parsed.pathname,
    useSecure,
  };
}

function endpointUrl({ hostname, port, path, useSecure }: OnvifEndpoint): string {
  return `${useSecure ? 'https' : 'http'}://${hostname}:${port}${path}`;
}

export class OnvifCamera {
  public readonly camera: CameraDevice;
  public readonly storage: DeviceStorage<OnvifStorageValues>;

  private device?: Onvif;
  private ptzSensor?: OnvifPTZSensor;
  private motionSensor?: OnvifMotionSensor;
  private objectSensor?: OnvifObjectSensor;
  private faceSensor?: OnvifFaceSensor;
  private audioSensor?: OnvifAudioSensor;
  private dynamicCapabilities = new Set<EventCategory>();
  private motionClasses = new Set<'person' | 'vehicle' | 'animal'>();
  private eventLoopRunning = false;
  private capabilities?: OnvifCapabilities;
  private lastEventErrorMessage?: string;

  private reconnectInFlight?: Promise<Error | undefined>;
  private suppressReconnect = false;
  private retryTimer?: NodeJS.Timeout;
  private retrying = false;
  private destroyed = false;

  private readonly logger: LoggerService;

  constructor(camera: CameraDevice, logger: LoggerService) {
    this.camera = camera;
    this.logger = logger;
    this.storage = this.createStorage();
  }

  async initialize(initialCredentials?: { username: string; password: string; url: string }): Promise<void> {
    if (initialCredentials) {
      this.suppressReconnect = true;
      try {
        this.storage.values.username = initialCredentials.username;
        this.storage.values.password = initialCredentials.password;
        this.storage.values.url = initialCredentials.url;
        await this.storage.save();
      } finally {
        this.suppressReconnect = false;
      }
    }

    const values = this.storage.values;
    if (!values?.username || !values?.password || !values?.url) {
      this.camera.logger.attention('Please configure the ONVIF settings');
      return;
    }

    await this.connect(values.url, values.username, values.password);
  }

  private async connect(url: string, username: string, password: string): Promise<Error | undefined> {
    this.clearRetry();

    let device: Onvif;
    try {
      device = await this.connectToDevice(url, username, password);
    } catch (error) {
      if (this.destroyed) return undefined;
      if (this.retrying) {
        this.camera.logger.debug('ONVIF device still unreachable:', error instanceof Error ? error.message : error);
      } else {
        this.camera.logger.error(`Failed to connect to ONVIF device, retrying every ${RETRY_INTERVAL_MS / 1000}s:`, error);
      }
      this.retrying = true;
      this.scheduleRetry();
      return error instanceof Error ? error : new Error(String(error));
    }

    if (this.destroyed) return undefined;

    this.retrying = false;
    this.device = device;
    this.camera.logger.log('Connected to ONVIF device');

    this.camera.connect();

    try {
      this.capabilities = await this.detectCapabilities();
      this.camera.logger.debug(
        'ONVIF capabilities:',
        JSON.stringify({ hasPTZ: this.capabilities.hasPTZ, hasEvents: this.capabilities.hasEvents, advertisedTypes: this.capabilities.advertisedTypes }),
      );
      const topicSet = this.capabilities.eventProperties?.topicSet;
      if (topicSet) this.camera.logger.debug('ONVIF event topics:', extractTopicPaths(topicSet).join(', '));

      if (this.capabilities.hasPTZ) {
        await this.setupPTZSensor(this.device);
      }

      if (this.capabilities.hasEvents && this.capabilities.advertisedTypes.length > 0) {
        await this.setupEventSensors();
        this.updateEventLoop();
      }
    } catch (error) {
      this.camera.logger.error('Failed to set up ONVIF device:', error);
    }

    return undefined;
  }

  private scheduleRetry(): void {
    this.retryTimer = setTimeout(() => {
      this.retryTimer = undefined;
      this.connectOnce();
    }, RETRY_INTERVAL_MS);
  }

  private clearRetry(): void {
    clearTimeout(this.retryTimer);
    this.retryTimer = undefined;
  }

  private async setupPTZSensor(device: Onvif): Promise<void> {
    this.ptzSensor = new OnvifPTZSensor(this.camera, device);
    await this.camera.addSensor(this.ptzSensor);

    this.ptzSensor.onAssignmentChanged.subscribe((assigned) => {
      if (assigned) {
        this.ptzSensor!.initialize();
        this.camera.logger.log('PTZ sensor initialized (assignment changed)');
      }
    });

    if (this.ptzSensor.isAssigned) {
      await this.ptzSensor.initialize();
    }
  }

  async reconnect(): Promise<void> {
    if (this.suppressReconnect) return;
    if (!this.reconnectInFlight) {
      this.camera.logger.log('Reconnecting to ONVIF device...');
    }
    await this.connectOnce();
  }

  private connectOnce(): Promise<Error | undefined> {
    this.reconnectInFlight ??= this.doReconnect().finally(() => {
      this.reconnectInFlight = undefined;
    });
    return this.reconnectInFlight;
  }

  private async doReconnect(): Promise<Error | undefined> {
    const values = this.storage.values;

    if (!values?.username || !values?.password || !values?.url) {
      this.camera.logger.warn('Cannot reconnect: missing credentials');
      return new Error('Username, password and URL are needed');
    }

    this.stopEventLoop();

    return this.connect(values.url, values.username, values.password);
  }

  private async saveAndReconnect({ username, password, url }: OnvifStorageValues): Promise<FormSubmitResponse> {
    this.suppressReconnect = true;
    try {
      await this.storage.setConfig({ username, password, url });
    } finally {
      this.suppressReconnect = false;
    }

    this.camera.logger.log('Reconnecting to ONVIF device...');

    let timer: NodeJS.Timeout | undefined;
    const waiting = new Promise<FormSubmitResponse>((resolve) => {
      timer = setTimeout(() => resolve({ toast: { type: 'info', message: 'Saved. No answer from the camera yet, still trying.' } }), CONNECT_FEEDBACK_MS);
    });

    try {
      return await Promise.race([this.connectWithNewValues(), waiting]);
    } finally {
      clearTimeout(timer);
    }
  }

  private async connectWithNewValues(): Promise<FormSubmitResponse> {
    await this.reconnectInFlight;

    const error = await this.connectOnce();
    return {
      toast: error ? { type: 'error', message: `Saved, but not connected: ${error.message}` } : { type: 'success', message: 'Saved and connected' },
    };
  }

  destroy(): void {
    this.destroyed = true;
    this.clearRetry();
    this.stopEventLoop();
    this.logger.log('Camera removed, cleaning up:', this.camera.name);
  }

  private async setupEventSensors(): Promise<void> {
    const types = this.capabilities?.advertisedTypes ?? [];

    if (types.includes('motion')) {
      this.motionSensor = new OnvifMotionSensor(this.camera, this.topicsForTypes(['motion']));
      await this.camera.addSensor(this.motionSensor);
      this.motionSensor.onAssignmentChanged.subscribe(() => this.updateEventLoop());
    }

    if (types.includes('person') || types.includes('vehicle') || types.includes('animal')) {
      this.objectSensor = new OnvifObjectSensor(this.camera, this.topicsForTypes(['person', 'vehicle', 'animal']));
      await this.camera.addSensor(this.objectSensor);
      this.objectSensor.onAssignmentChanged.subscribe(() => this.updateEventLoop());
    }

    if (types.includes('face')) {
      this.faceSensor = new OnvifFaceSensor(this.camera, this.topicsForTypes(['face']));
      await this.camera.addSensor(this.faceSensor);
      this.faceSensor.onAssignmentChanged.subscribe(() => this.updateEventLoop());
    }

    if (types.includes('audio')) {
      this.audioSensor = new OnvifAudioSensor(this.camera, this.topicsForTypes(['audio']));
      await this.camera.addSensor(this.audioSensor);
      this.audioSensor.onAssignmentChanged.subscribe(() => this.updateEventLoop());
    }
  }

  private topicsForTypes(types: EventCategory[]): string[] {
    const topicSet = this.capabilities?.eventProperties?.topicSet;
    if (!topicSet) return [];
    return extractTopicPaths(topicSet).filter((topic) => types.includes(categorizeEvent(topic)));
  }

  private updateEventLoop(): void {
    const anyAssigned = [this.motionSensor, this.objectSensor, this.faceSensor, this.audioSensor].some((s) => s?.isAssigned);

    if (anyAssigned && !this.eventLoopRunning) {
      this.startEventLoop();
    } else if (!anyAssigned && this.eventLoopRunning) {
      this.stopEventLoop();
    }
  }

  private startEventLoop(): void {
    if (!this.device || !this.capabilities || this.eventLoopRunning) return;

    this.device.events.on('event', (message: NotificationMessage) => {
      this.handleEvent(message, this.capabilities!);
    });

    this.device.events.on('error', (error: Error) => {
      if (error.message !== this.lastEventErrorMessage) {
        this.camera.logger.warn('ONVIF event error:', error.message);
        this.lastEventErrorMessage = error.message;
      } else {
        this.camera.logger.trace('ONVIF event error (repeated):', error.message);
      }
    });

    this.device.events.on('pull', () => {
      if (this.lastEventErrorMessage) {
        this.camera.logger.log('ONVIF event polling recovered');
        this.lastEventErrorMessage = undefined;
      }
    });

    this.device.events.on('resubscribed', () => {
      this.camera.logger.trace('ONVIF pullpoint (re)subscribed');
    });

    this.device.events.on('renewfailed', (error: Error) => {
      this.camera.logger.debug('ONVIF subscription renew failed:', error.message ?? error);
    });

    this.device.events.on('pulltimeoutfallback', (timeout: string) => {
      this.camera.logger.debug(`ONVIF pull timeout reduced to ${timeout} (camera closes long polls early)`);
    });

    this.device.events.startEventLoop({ messageLimit: 10 });
    this.eventLoopRunning = true;
    this.camera.logger.log('Started ONVIF event listening (detection sensors assigned)');
  }

  private stopEventLoop(): void {
    if (!this.device || !this.eventLoopRunning) return;

    this.device.events.stopEventLoop();
    this.eventLoopRunning = false;
    this.camera.logger.log('Stopped ONVIF event listening (no detection sensors assigned)');
  }

  private handleEvent(message: NotificationMessage, capabilities: OnvifCapabilities): void {
    const motionData = parseMotionEvent(message);
    if (motionData) {
      this.trackDynamicCapability('motion', capabilities);
      if (this.motionSensor) {
        this.motionSensor.handleMotion(motionData);
      }
      this.handleMotionClasses(motionData);

      return;
    }

    const detectionData = parseDetectionEvent(message);
    if (detectionData) {
      this.trackDynamicCapability(detectionData.category, capabilities);

      if (detectionData.category === 'face' && this.faceSensor) {
        this.faceSensor.handleDetection(detectionData);
      } else if ((detectionData.category === 'person' || detectionData.category === 'vehicle' || detectionData.category === 'animal') && this.objectSensor) {
        this.objectSensor.handleDetection({
          category: detectionData.category,
          isDetected: detectionData.isDetected,
          rule: detectionData.rule,
        });
      }
      return;
    }

    const audioData = parseAudioEvent(message);
    if (audioData && this.audioSensor) {
      this.audioSensor.handleAudio(audioData);
      this.trackDynamicCapability('audio', capabilities);
    }
  }

  private handleMotionClasses(data: MotionEventData): void {
    if (!this.objectSensor) return;

    // the motion alarm is one state for all classes, its end ends every class it brought
    if (!data.isMotion) {
      for (const category of this.motionClasses) this.objectSensor.handleDetection({ category, isDetected: false });
      this.motionClasses.clear();
      return;
    }

    for (const classType of data.classTypes ?? []) {
      const category = categorizeClassType(classType);
      if (category !== 'person' && category !== 'vehicle' && category !== 'animal') continue;
      this.motionClasses.add(category);
      this.objectSensor.handleDetection({ category, isDetected: true });
    }
  }

  private trackDynamicCapability(category: EventCategory, capabilities: OnvifCapabilities): void {
    if (!this.dynamicCapabilities.has(category) && !capabilities.advertisedTypes.includes(category)) {
      this.dynamicCapabilities.add(category);
      this.camera.logger.debug(`Discovered new capability (not in TopicSet): ${category}`);

      if (capabilities.eventProperties) {
        const allTypes = getAllSupportedDetectionTypes(capabilities.eventProperties, Array.from(this.dynamicCapabilities));
        this.camera.logger.debug('All detection types:', allTypes.join(', '));
      }
    } else {
      this.dynamicCapabilities.add(category);
    }
  }

  private async connectToDevice(url: string, username: string, password: string): Promise<Onvif> {
    const endpoint = onvifEndpoint(url);
    const device = new Onvif({ ...endpoint, username, password, preserveAddress: true });

    try {
      return await device.connect();
    } catch (error) {
      throw new Error(`${endpointUrl(endpoint)}: ${error instanceof Error ? error.message : error}`, { cause: error });
    }
  }

  private async detectCapabilities(): Promise<OnvifCapabilities> {
    if (!this.device) {
      return { hasPTZ: false, hasEvents: false, advertisedTypes: [] };
    }

    const hasPTZ = this.device.defaultProfile?.PTZConfiguration !== undefined;
    const hasEvents = this.device.uri.events !== undefined;

    let eventProperties: EventProperties | undefined;
    let advertisedTypes: EventCategory[] = [];

    if (hasEvents) {
      try {
        eventProperties = await this.device.events.getEventProperties();
        advertisedTypes = getSupportedDetectionTypes(eventProperties);
      } catch (error) {
        // thingino (onvif_simple_server before 02/2026) truncates this response, its events still work
        advertisedTypes = ['motion'];
        this.camera.logger.warn('Could not read ONVIF event properties, assuming motion support:', error instanceof Error ? error.message : error);
      }
    }

    return { hasPTZ, hasEvents, eventProperties, advertisedTypes };
  }

  private createStorage(): DeviceStorage<OnvifStorageValues> {
    return this.camera.createStorage<OnvifStorageValues>([
      {
        type: 'string',
        key: 'username',
        title: 'Username',
        description: "Username for the camera's ONVIF account.",
        store: true,
        required: true,
        onSet: async () => {
          await this.reconnect();
        },
      },
      {
        type: 'string',
        format: 'password',
        key: 'password',
        title: 'Password',
        description: "Password for the camera's ONVIF account.",
        store: true,
        required: true,
        onSet: async () => {
          await this.reconnect();
        },
      },
      {
        type: 'string',
        key: 'url',
        title: 'URL',
        description: 'Camera address with its ONVIF port, e.g. http://192.168.1.100:8000. Without a port, 80 is used.',
        store: true,
        required: true,
        onSet: async () => {
          await this.reconnect();
        },
      },
      {
        type: 'submit',
        title: 'Save and reconnect',
        key: 'reconnect',
        description: 'Saves the values above and connects to the camera again.',
        onClick: async (values: OnvifStorageValues) => this.saveAndReconnect(values),
      },
    ]);
  }
}
