import { randomBytes } from 'node:crypto';

import { API_EVENT, BasePlugin } from '@camera.ui/sdk';

import { Camera } from './camera.js';
import { authorizationUrl, codeFromRedirect, exchangeCode, NestApi, NestApiError } from './nest/api.js';
import { EventStream, isTopicName, PubSub } from './nest/pubsub.js';
import { deviceIdOf, displayNameOf, hasLiveStream, hasTrait, idFromName, modelOf, NestTrait } from './nest/types.js';

import type {
  CameraConfig,
  CameraDevice,
  DeviceStorage,
  DiscoveredCamera,
  DiscoveryProvider,
  FormSubmitResponse,
  JsonSchema,
  JsonSchemaWithoutCallbacks,
  LoggerService,
  PluginAPI,
} from '@camera.ui/sdk';
import type { NestDevice, NestEventMessage } from './nest/types.js';
import type { NestConfig, NestSignInValues } from './types.js';

const RETRY_DELAYS_MS = [5_000, 15_000, 30_000, 60_000, 120_000, 300_000];
const ID_PREFIX = 'nest:';
const DEFAULT_TOPIC = 'camera-ui-nest';
const SUBSCRIPTION_KEY = '_subscription';
const DEVICE_REFRESH_MS = 15 * 60_000;
const EVENT_MAX_AGE_MS = 60_000;
const DISCOVERY_REFRESH_MS = 60_000;
const REDIRECT_FIELD: JsonSchemaWithoutCallbacks = {
  type: 'string',
  key: 'redirect',
  title: 'Address after sign-in',
  description: 'After you allow access, Google opens google.com. Copy that address from the address bar and paste it here.',
  required: true,
};

export default class NestPlugin extends BasePlugin<NestConfig> implements DiscoveryProvider {
  private nestCameras = new Map<string, Camera>();
  private nestDevices = new Map<string, NestDevice>();
  private existingCameras = new Map<string, CameraDevice>();
  private connecting?: Promise<void>;
  private connectQueued?: Promise<void>;
  private retryTimer?: NodeJS.Timeout;
  private retryAttempt = 0;
  private refreshTimer?: NodeJS.Timeout;
  private client?: NestApi;
  private clientKey = '';
  private events?: EventStream;
  private listedAt = 0;
  private announced = new Set<string>();

  constructor(logger: LoggerService, api: PluginAPI, storage: DeviceStorage<NestConfig>) {
    super(logger, api, storage);

    this.api.on(API_EVENT.FINISH_LAUNCHING, this.start.bind(this));
    this.api.on(API_EVENT.SHUTDOWN, this.stop.bind(this));
  }

  get storageSchema(): JsonSchema[] {
    return [
      {
        type: 'string',
        key: 'projectId',
        title: 'Device Access Project ID',
        description: 'ID of your project in the Device Access Console.',
        required: true,
        store: true,
      },
      {
        type: 'string',
        key: 'clientId',
        title: 'OAuth Client ID',
        description: 'Client ID of the OAuth client in your Google Cloud project, it ends with .apps.googleusercontent.com.',
        required: true,
        store: true,
      },
      {
        type: 'string',
        key: 'clientSecret',
        title: 'OAuth Client Secret',
        description: 'Client secret of the same OAuth client.',
        format: 'password',
        required: true,
        store: true,
      },
      {
        type: 'string',
        key: 'refreshToken',
        title: 'Refresh Token',
        description: 'Filled in by Sign in with Google. If you already have a refresh token for this client, enter it here instead.',
        format: 'password',
        store: true,
        onSet: async () => {
          await this.scheduleConnect();
        },
      },
      {
        type: 'string',
        key: 'cloudProjectId',
        title: 'Cloud Project ID',
        description: 'ID of your Google Cloud project. Needed for motion, person, sound and doorbell events.',
        store: true,
        onSet: async () => {
          this.stopEvents();
          await this.scheduleConnect();
        },
      },
      {
        type: 'string',
        key: 'topic',
        title: 'Pub/Sub Topic',
        description: 'Filled in by the plugin. Enter it as the Pub/Sub topic of your Device Access project. To use a topic you already have, enter it here.',
        store: true,
        onSet: async (topic: string) => {
          if (topic === this.events?.topic) return;
          this.stopEvents();
          await this.scheduleConnect();
        },
      },
      {
        type: 'submit',
        key: 'onSignIn',
        title: 'Sign in with Google',
        description: 'Opens Google to allow access to your Nest devices.',
        onClick: this.onSignIn.bind(this),
      },
    ];
  }

  public async configureCameras(cameras: CameraDevice[]): Promise<void> {
    for (const camera of cameras) {
      this.existingCameras.set(camera.id, camera);
    }
  }

  public async onCameraAdded(camera: CameraDevice): Promise<void> {
    this.existingCameras.set(camera.id, camera);

    const deviceId = camera.nativeId;
    if (!deviceId) {
      this.logger.warn(`Camera ${camera.name} has no nativeId, skipping initialization`);
      return;
    }

    const device = this.nestDevices.get(deviceId);
    if (device) {
      await this.initializeCamera(device, camera);
    } else {
      this.logger.debug(`Nest device ${deviceId} not yet discovered, will initialize when available`);
    }
  }

  public async onCameraReleased(cameraId: string): Promise<void> {
    const cameraDevice = this.existingCameras.get(cameraId);
    this.existingCameras.delete(cameraId);
    if (!cameraDevice?.nativeId) return;

    this.nestCameras.get(cameraDevice.nativeId)?.stop();
    this.nestCameras.delete(cameraDevice.nativeId);
    const device = this.nestDevices.get(cameraDevice.nativeId);
    if (device) {
      await this.api.deviceManager.pushDiscoveredCameras([toDiscovered(device)]);
    }
  }

  public async onDiscoverCameras(): Promise<DiscoveredCamera[]> {
    if (Date.now() - this.listedAt > DISCOVERY_REFRESH_MS) await this.scheduleConnect();
    return this.getDiscoveredCameras();
  }

  public async onGetCameraSettings(_camera: DiscoveredCamera): Promise<JsonSchemaWithoutCallbacks[]> {
    return [];
  }

  public async onAdoptCamera(camera: DiscoveredCamera, _settings: Record<string, unknown>): Promise<CameraConfig> {
    const deviceId = camera.id.replace(ID_PREFIX, '');
    const device = this.nestDevices.get(deviceId);
    if (!device) {
      throw new Error(`Nest device ${deviceId} not found`);
    }

    this.logger.log(`Adopted camera: ${displayNameOf(device)}`);

    return {
      name: displayNameOf(device),
      nativeId: deviceId,
      isCloud: true,
      type: hasTrait(device, NestTrait.Chime) ? 'doorbell' : 'camera',
      info: {
        manufacturer: 'Google',
        model: modelOf(device),
        supportUrl: 'https://support.google.com/googlenest',
      },
      sources: [
        {
          name: 'Stream',
          role: 'high-resolution',
          // the plugin hands out the event image first and camera.ui only opens the stream without one
          useForSnapshot: false,
          hotMode: false,
          preload: false,
        },
      ],
    };
  }

  private async start(): Promise<void> {
    this.refreshTimer = setInterval(() => {
      this.scheduleConnect();
    }, DEVICE_REFRESH_MS);
    if (!this.nestApi()) return;

    try {
      await this.scheduleConnect();
    } catch (error: any) {
      this.logger.error('An error occured during connecting:', error);
    }
  }

  private stop(): void {
    this.announced.clear();
    clearTimeout(this.retryTimer);
    clearInterval(this.refreshTimer);
    this.stopEvents();
    this.nestCameras.forEach((camera) => camera.stop());
    this.nestDevices.clear();
    this.nestCameras.clear();
  }

  private nestApi(): NestApi | undefined {
    const { projectId, clientId, clientSecret, refreshToken } = this.storage.values;
    const key = projectId && clientId && clientSecret && refreshToken ? [projectId, clientId, clientSecret, refreshToken].join('\n') : '';
    if (key !== this.clientKey) {
      this.stopEvents();
      this.clientKey = key;
      this.client = key ? new NestApi(projectId!, clientId!, clientSecret!, refreshToken!) : undefined;
    }
    return this.client;
  }

  private async scheduleConnect(): Promise<void> {
    if (!this.connecting) {
      this.connecting = this.connect().finally(() => {
        this.connecting = undefined;
      });
      return this.connecting;
    }
    // a call during a run may bring new settings, so it gets a run of its own
    this.connectQueued ??= this.connecting.then(() => {
      this.connectQueued = undefined;
      return this.scheduleConnect();
    });
    return this.connectQueued;
  }

  private async connect(): Promise<void> {
    clearTimeout(this.retryTimer);

    const nestApi = this.nestApi();
    if (!nestApi) return;

    let devices: NestDevice[];
    try {
      devices = await nestApi.listDevices();
    } catch (error) {
      if (error instanceof NestApiError && error.status < 500 && error.status !== 429) {
        this.logger.error(`Google refused the request: ${error.message}. ${hintFor(error)}`);
      } else {
        this.retry(error);
      }
      return;
    }
    this.retryAttempt = 0;
    this.listedAt = Date.now();

    try {
      await this.updateDevices(devices.filter(hasLiveStream));
    } catch (error) {
      this.logger.error('An error occured during connecting:', error);
    }

    if (this.events) return;
    try {
      await this.startEvents(nestApi);
    } catch (error) {
      this.logger.error('Could not start the Nest events:', error);
    }
  }

  private async startEvents(client: NestApi): Promise<void> {
    const { projectId, cloudProjectId } = this.storage.values;
    if (!cloudProjectId) return;
    if (cloudProjectId === projectId) {
      this.logger.error('The Cloud project ID is the ID of your Google Cloud project, not the one of the Device Access project.');
      return;
    }

    const storedTopic = this.storage.values.topic?.trim() ?? '';
    const topic = storedTopic.length > 0 ? storedTopic : `projects/${cloudProjectId}/topics/${DEFAULT_TOPIC}`;
    if (!isTopicName(topic)) {
      this.logger.error(`"${topic}" is no Pub/Sub topic, it has the form projects/<project>/topics/<name>.`);
      return;
    }

    const pubsub = new PubSub(client);
    const subscription = await this.subscriptionFor(cloudProjectId, topic, pubsub);
    const prepare = async (): Promise<void> => {
      // a topic in another project belongs to someone who set it up already
      if (topic.startsWith(`projects/${cloudProjectId}/topics/`)) await pubsub.ensureTopic(topic);
      const created = await pubsub.ensureSubscription(subscription, topic);
      if (this.storage.values.topic !== topic) await this.storage.setConfig({ topic });
      this.logger.log(`Receiving events through ${topic}. Your Device Access project needs this topic for its events.`);
      // google starts sending to a new subscription after the next device list
      if (created) this.scheduleConnect();
    };

    this.events = new EventStream(pubsub, topic, subscription, this.logger, prepare, (message) => this.onEventMessage(message));
    this.events.start();
  }

  private stopEvents(): void {
    this.events?.stop();
    this.events = undefined;
  }

  private async subscriptionFor(cloudProjectId: string, topic: string, pubsub: PubSub): Promise<string> {
    const stored = await this.storage.getValue<{ name: string; topic: string }>(SUBSCRIPTION_KEY);
    if (stored?.topic === topic && stored.name.startsWith(`projects/${cloudProjectId}/subscriptions/`)) return stored.name;

    if (stored) {
      await pubsub.deleteSubscription(stored.name).catch((error: Error) => {
        this.logger.warn(`Could not delete the old subscription ${stored.name}: ${error.message}`);
      });
    }
    const name = `projects/${cloudProjectId}/subscriptions/${DEFAULT_TOPIC}-${randomBytes(4).toString('hex')}`;
    await this.storage.setInternalValue(SUBSCRIPTION_KEY, { name, topic });
    return name;
  }

  private onEventMessage(message: NestEventMessage): void {
    if (message.relationUpdate) {
      this.scheduleConnect();
      return;
    }

    const update = message.resourceUpdate;
    if (!update?.events) return;
    if (Date.now() - Date.parse(message.timestamp) > EVENT_MAX_AGE_MS) {
      this.logger.debug(`Skipped a Nest event from ${message.timestamp}, it came too late`);
      return;
    }

    this.nestCameras.get(idFromName(update.name))?.onEvents(message);
  }

  private retry(error: Error): void {
    const delay = RETRY_DELAYS_MS[Math.min(this.retryAttempt++, RETRY_DELAYS_MS.length - 1)];
    this.logger.warn(`Google is not reachable (${error.message}), next try in ${delay / 1000} s`);
    this.retryTimer = setTimeout(() => {
      this.scheduleConnect();
    }, delay);
  }

  private async onSignIn(values: NestSignInValues): Promise<FormSubmitResponse> {
    const projectId = (values.projectId ?? this.storage.values.projectId)?.trim();
    const clientId = (values.clientId ?? this.storage.values.clientId)?.trim();
    const clientSecret = (values.clientSecret ?? this.storage.values.clientSecret)?.trim();

    if (!projectId || !clientId || !clientSecret) {
      return { toast: { message: 'Enter the Device Access project ID, OAuth client ID and client secret first.', type: 'error' } };
    }

    if (!values.redirect) {
      return { open: authorizationUrl(projectId, clientId), schema: [REDIRECT_FIELD] };
    }

    const code = codeFromRedirect(values.redirect);
    if (!code) {
      return {
        toast: { message: 'This address has no code. Copy the whole address Google opened after you allowed access.', type: 'error' },
        schema: [REDIRECT_FIELD],
      };
    }

    try {
      const refreshToken = await exchangeCode(clientId, clientSecret, code);
      await this.storage.setConfig({ projectId, clientId, clientSecret, refreshToken });
      await (this.connectQueued ?? this.connecting ?? this.scheduleConnect());

      return { toast: { message: `Signed in to Google, ${this.nestDevices.size} camera(s) found.`, type: 'success' } };
    } catch (error: any) {
      const message = `Google refused the sign-in: ${error.message}`;
      this.logger.error(message);
      return { toast: { message, type: 'error' } };
    }
  }

  private async updateDevices(devices: NestDevice[]): Promise<void> {
    for (const device of devices) {
      const deviceId = deviceIdOf(device);
      this.nestDevices.set(deviceId, device);
      this.nestCameras.get(deviceId)?.update(device);

      const cameraDevice = Array.from(this.existingCameras.values()).find((camera) => camera.nativeId === deviceId);
      if (cameraDevice) await this.initializeCamera(device, cameraDevice);
    }

    const discovered = this.getDiscoveredCameras().filter((camera) => !this.announced.has(camera.id));
    if (discovered.length > 0) {
      this.logger.debug(`Found ${discovered.length} new camera(s), pushing to discovery...`);
      await this.api.deviceManager.pushDiscoveredCameras(discovered);
      discovered.forEach((camera) => this.announced.add(camera.id));
    }
  }

  private async initializeCamera(device: NestDevice, cameraDevice: CameraDevice): Promise<void> {
    const deviceId = deviceIdOf(device);
    if (this.nestCameras.has(deviceId)) return;

    const camera = new Camera(cameraDevice, this.storage, device, () => this.client);
    await camera.initialize();

    this.nestCameras.set(deviceId, camera);
    this.logger.debug(`Initialized camera: ${displayNameOf(device)}`);
  }

  private getDiscoveredCameras(): DiscoveredCamera[] {
    const adopted = new Set(Array.from(this.existingCameras.values(), (camera) => camera.nativeId));
    return Array.from(this.nestDevices.entries())
      .filter(([deviceId]) => !adopted.has(deviceId))
      .map(([, device]) => toDiscovered(device));
  }
}

function toDiscovered(device: NestDevice): DiscoveredCamera {
  return {
    id: `${ID_PREFIX}${deviceIdOf(device)}`,
    name: displayNameOf(device),
    manufacturer: 'Google',
    model: modelOf(device),
  };
}

function hintFor(error: NestApiError): string {
  if (error.reason === 'invalid_grant') {
    return 'Sign in with Google again in the plugin settings. While the OAuth app in your Google Cloud project is in testing, Google ends the sign-in after a week.';
  }
  if (error.reason === 'invalid_client') return 'Check the client ID and client secret in the plugin settings.';
  return 'Check the project ID and that the OAuth client is added to the Device Access project.';
}
