import { API_EVENT, BasePlugin } from '@camera.ui/sdk';

import { ProtectAccessories } from './accessories.js';
import { cameraConfig, cameraName, cameraNativeId, isOwnExport, isPackageCamera, ProtectCamera, protectCameraId } from './camera.js';
import { ProtectConsole } from './console.js';

import type {
  AdoptedSensor,
  CameraConfig,
  CameraDevice,
  DeviceStorage,
  DiscoveredCamera,
  DiscoveredSensor,
  DiscoveryProvider,
  JsonSchema,
  JsonSchemaWithoutCallbacks,
  LoggerService,
  PluginAPI,
  Sensor,
  SensorDiscoveryProvider,
} from '@camera.ui/sdk';
import type { Camera, ConnectionTransition, ProtectCameraConfig, ProtectClient, ProtectResponse, ProtectRingtoneConfig, RawPacket, TypedEvent } from 'unifi-protect';
import type { HttpMethod } from './console.js';
import type { LcdPreset } from './controls.js';
import type { ProtectEventPayload, StorageValues } from './types.js';

const DISCOVERY_PREFIX = 'unifi-protect:';
const RECONNECT_DELAY_MS = 2_000;

export default class UnifiProtectPlugin extends BasePlugin<StorageValues> implements DiscoveryProvider, SensorDiscoveryProvider {
  private console?: ProtectConsole;
  private reconnectTimer?: NodeJS.Timeout;
  private reachable = false;
  private readonly devices = new Map<string, CameraDevice>();
  private readonly cameras = new Map<string, ProtectCamera>();
  private readonly eventCameras = new Map<string, string>();
  private readonly accessories = new ProtectAccessories({
    api: (path, method, payload) => this.request(path, method, payload),
    logger: this.logger,
    ringtones: () => this.ringtones(),
  });

  constructor(logger: LoggerService, api: PluginAPI, storage: DeviceStorage<StorageValues>) {
    super(logger, api, storage);

    this.api.on(API_EVENT.FINISH_LAUNCHING, () => this.start());
    this.api.on(API_EVENT.SHUTDOWN, () => this.stop());
  }

  get storageSchema(): JsonSchema[] {
    return [
      {
        type: 'string',
        key: 'host',
        title: 'Host',
        description: 'Address of the UniFi console that runs Protect, for example 192.168.1.1.',
        required: true,
        store: true,
        onSet: async () => this.reconnectSoon(),
      },
      {
        type: 'string',
        key: 'username',
        title: 'Username',
        description: 'A local user of the console, not your UI account.',
        required: true,
        store: true,
        onSet: async () => this.reconnectSoon(),
      },
      {
        type: 'string',
        key: 'password',
        title: 'Password',
        description: 'Password of the local user.',
        format: 'password',
        required: true,
        store: true,
        onSet: async () => this.reconnectSoon(),
      },
      {
        type: 'boolean',
        key: 'talkbackDirect',
        title: 'Two-way audio directly to the cameras',
        description: 'Sends your voice straight to the camera without converting it. camera.ui has to reach the cameras themselves, not only the console.',
        required: false,
        defaultValue: false,
        store: true,
      },
    ];
  }

  public async configureCameras(cameras: CameraDevice[]): Promise<void> {
    for (const camera of cameras) {
      if (camera.nativeId) this.devices.set(camera.nativeId, camera);
    }
  }

  public async onCameraAdded(device: CameraDevice): Promise<void> {
    if (!device.nativeId) return;
    this.devices.set(device.nativeId, device);
    const camera = this.console?.client?.camera(protectCameraId(device.nativeId));
    if (camera) await this.attachCamera(device, camera);
  }

  public async onCameraReleased(cameraId: string): Promise<void> {
    const nativeId = [...this.devices].find(([, device]) => device.id === cameraId)?.[0];
    if (!nativeId) return;
    this.devices.delete(nativeId);
    await this.cameras.get(nativeId)?.release();
    this.cameras.delete(nativeId);
    await this.pushDiscoveredCameras();
  }

  public async onDiscoverCameras(): Promise<DiscoveredCamera[]> {
    return this.discoverableCameras();
  }

  public async onGetCameraSettings(_camera: DiscoveredCamera): Promise<JsonSchemaWithoutCallbacks[]> {
    return [];
  }

  public async onAdoptCamera(camera: DiscoveredCamera, _credentials: Record<string, unknown>): Promise<CameraConfig> {
    const nativeId = camera.id.replace(DISCOVERY_PREFIX, '');
    const config = this.console?.client?.camera(protectCameraId(nativeId))?.config;
    if (!config) throw new Error(`UniFi Protect camera ${camera.name} is not available`);
    return cameraConfig(config, isPackageCamera(nativeId));
  }

  public async onDiscoverSensors(): Promise<DiscoveredSensor[]> {
    return this.accessories.discover();
  }

  public async configureAdoptedSensors(records: AdoptedSensor[]): Promise<Sensor<any, any, any>[]> {
    return records.flatMap((record) => this.accessories.adopt(record) ?? []);
  }

  public async onSensorAdopted(record: AdoptedSensor): Promise<Sensor<any, any, any>> {
    const sensor = this.accessories.adopt(record);
    if (!sensor) throw new Error(`"${record.name}" is not a sensor of this plugin`);
    return sensor;
  }

  public async onSensorUnadopted(nativeId: string): Promise<void> {
    this.accessories.unadopt(nativeId);
  }

  private async start(): Promise<void> {
    const { host, username, password } = this.storage.values;
    if (!host || !username || !password) return;

    this.console = new ProtectConsole({ host, username, password }, this.logger, {
      connected: (client) => this.onConnected(client),
      packet: (raw) => this.onPacket(raw),
      event: (event) => this.onEvent(event),
      connection: (transition) => this.onConnectionChanged(transition),
    });
    await this.console.start();
  }

  private async stop(): Promise<void> {
    clearTimeout(this.reconnectTimer);
    this.setReachable(false);
    const console = this.console;
    this.console = undefined;
    await console?.stop();
  }

  private ringtones(): ProtectRingtoneConfig[] {
    const client = this.console?.client;
    if (!client) return [];
    // a console can hold the ringtones of other protect instances
    return client.ringtones.filter((ringtone) => ringtone.nvrMac === client.nvr.config.mac);
  }

  private userName(ulpId: string): string | undefined {
    const users = this.console?.client?.state.snapshot().users.values() ?? [];
    return [...users].find((user) => user.ucoreUserId === ulpId)?.name;
  }

  private request(path: string, method: HttpMethod, payload?: object): Promise<ProtectResponse> {
    if (!this.console) throw new Error('Not connected to UniFi Protect');
    return this.console.request(path, method, payload);
  }

  private reconnectSoon(): void {
    clearTimeout(this.reconnectTimer);
    this.reconnectTimer = setTimeout(async () => {
      this.logger.log('Settings changed, reconnecting to UniFi Protect');
      await this.stop();
      await this.start();
    }, RECONNECT_DELAY_MS);
  }

  private async onConnected(client: ProtectClient): Promise<void> {
    this.reachable = true;
    for (const camera of client.cameras) {
      for (const packageCamera of [false, true]) {
        const device = this.devices.get(cameraNativeId(camera.id, packageCamera));
        if (device) await this.attachCamera(device, camera);
      }
    }
    await this.pushDiscoveredCameras();
    await this.accessories.connect(client);
  }

  private async attachCamera(device: CameraDevice, camera: Camera): Promise<void> {
    const nativeId = device.nativeId!;
    const existing = this.cameras.get(nativeId);
    const { host, client } = this.console!;
    try {
      if (existing) {
        await existing.rebind(camera, host, client!.transport);
        return;
      }
      const presets = (): LcdPreset[] => client!.nvr.config.doorbellSettings?.allMessages ?? [];
      const talkbackDirect = (): boolean => this.storage.values.talkbackDirect ?? false;
      const controller = new ProtectCamera(device, camera, host, client!.transport, presets, talkbackDirect, isPackageCamera(nativeId));
      this.cameras.set(nativeId, controller);
      await controller.attach();
    } catch (error) {
      this.logger.error(`Could not set up ${device.name}:`, error);
    }
  }

  private onPacket(raw: RawPacket): void {
    this.accessories.onPacket(raw);
    const { header, payload } = raw;
    if (header.modelKey === 'ptzPreset') {
      this.onPresetPacket(payload as { camera?: string });
      return;
    }
    if (header.modelKey !== 'event') return;
    const event = payload as ProtectEventPayload;

    if (header.action === 'add' && event.camera) {
      if (this.cameras.get(event.camera)?.onEventAdded(header.id, event)) this.eventCameras.set(header.id, event.camera);
      return;
    }

    const cameraId = this.eventCameras.get(header.id);
    if (header.action === 'update' && cameraId && !this.cameras.get(cameraId)?.onEventUpdated(header.id, event)) {
      this.eventCameras.delete(header.id);
    }
  }

  private onPresetPacket({ camera }: { camera?: string }): void {
    // only an added preset names its camera
    const cameras = camera ? [this.cameras.get(camera)] : [...this.cameras.values()];
    for (const controller of cameras) controller?.onPresetsChanged();
  }

  private onEvent(event: TypedEvent): void {
    this.accessories.onEvent(event);
    if (event.kind === 'bootstrapLoaded') {
      for (const camera of this.cameras.values()) {
        camera.sync(this.reachable);
        camera.syncControls();
      }
      this.pushDiscoveredCameras();
      this.accessories.load(event.data);
    } else if (event.kind === 'deviceAdded' && event.modelKey === 'camera') {
      this.pushDiscoveredCameras();
    } else if (event.kind === 'devicePatched' && event.modelKey === 'camera') {
      for (const packageCamera of [false, true]) this.cameras.get(cameraNativeId(event.id, packageCamera))?.onStateChanged(event.patch as Partial<ProtectCameraConfig>);
    } else if (event.kind === 'authDetected') {
      this.cameras.get(event.cameraId)?.onAuth(event.method, event.metadata, (ulpId) => this.userName(ulpId));
    }
  }

  private onConnectionChanged({ to, reason }: ConnectionTransition): void {
    // packets missed while reconnecting can hold the end of an open event
    if (to === 'reconnecting') this.clearEvents();
    if (to === 'lost') this.logger.warn(`Lost the connection to UniFi Protect${reason ? `: ${reason}` : ''}`);
    if (to === 'healthy' || to === 'lost') this.setReachable(to === 'healthy');
  }

  private setReachable(reachable: boolean): void {
    if (this.reachable === reachable) return;
    this.reachable = reachable;
    if (reachable) this.logger.log('Connection to UniFi Protect is back');
    else this.clearEvents();
    for (const camera of this.cameras.values()) camera.sync(reachable);
    this.accessories.setReachable(reachable);
  }

  private clearEvents(): void {
    this.eventCameras.clear();
    for (const camera of this.cameras.values()) camera.clearEvents();
  }

  private async pushDiscoveredCameras(): Promise<void> {
    const discovered = this.discoverableCameras();
    if (discovered.length) await this.api.deviceManager.pushDiscoveredCameras(discovered);
  }

  private discoverableCameras(): DiscoveredCamera[] {
    const configs = (this.console?.client?.cameras ?? []).flatMap((camera) => camera.peek() ?? []);
    return configs
      .filter((config) => config.isAdopted && !isOwnExport(config))
      .flatMap((config) => (config.featureFlags.hasPackageCamera ? [false, true] : [false]).map((packageCamera) => ({ config, packageCamera })))
      .filter(({ config, packageCamera }) => !this.devices.has(cameraNativeId(config.id, packageCamera)))
      .map(({ config, packageCamera }) => ({
        id: `${DISCOVERY_PREFIX}${cameraNativeId(config.id, packageCamera)}`,
        name: cameraName(config, packageCamera),
        manufacturer: config.isThirdPartyCamera ? undefined : 'Ubiquiti',
        model: config.marketName ?? config.type,
        address: config.host ?? undefined,
      }));
  }
}
