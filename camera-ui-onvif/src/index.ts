import { API_EVENT, BasePlugin } from '@camera.ui/sdk';
import { Discovery } from '@seydx/onvif';

import { OnvifCamera, onvifEndpoint } from './camera.js';

import type {
  CameraConfig,
  CameraDevice,
  DeviceStorage,
  DiscoveredCamera,
  DiscoveryProvider,
  JsonSchemaWithoutCallbacks,
  LoggerService,
  PluginAPI,
} from '@camera.ui/sdk';
import type { DiscoveryInfo, Onvif } from '@seydx/onvif';

interface OnvifDiscoveredDevice {
  id: string;
  name: string;
  model?: string;
  onvif: Onvif;
  urn?: string;
  username?: string;
  password?: string;
}

const GO2RTC = 'go2rtc';

export default class OnvifPlugin extends BasePlugin implements DiscoveryProvider {
  private cameras = new Map<string, OnvifCamera>();

  private existingCameras = new Map<string, CameraDevice>();

  private discoveredDevices = new Map<string, OnvifDiscoveredDevice>();

  constructor(logger: LoggerService, api: PluginAPI, storage: DeviceStorage<any>) {
    super(logger, api, storage);

    this.api.on(API_EVENT.SHUTDOWN, this.stop.bind(this));
  }

  public async configureCameras(cameras: CameraDevice[]): Promise<void> {
    for (const camera of cameras) {
      this.existingCameras.set(camera.id, camera);
      await this.initializeCamera(camera);
    }
  }

  public async onCameraAdded(camera: CameraDevice): Promise<void> {
    this.existingCameras.set(camera.id, camera);

    let initialCredentials: { username: string; password: string; url: string } | undefined;
    if (camera.nativeId) {
      const device = this.discoveredDevices.get(camera.nativeId);
      if (device?.username && device?.password) {
        const onvifUrl = `http://${device.onvif.hostname}:${device.onvif.port}`;
        initialCredentials = {
          username: device.username,
          password: device.password,
          url: onvifUrl,
        };
        // the device info stays for onCameraReleased
        delete device.username;
        delete device.password;
      }
    }

    await this.initializeCamera(camera, initialCredentials);
  }

  public async onCameraReleased(cameraId: string): Promise<void> {
    const cameraDevice = this.existingCameras.get(cameraId);

    const onvifCamera = this.cameras.get(cameraId);
    if (onvifCamera) {
      onvifCamera.destroy();
      this.cameras.delete(cameraId);
    }

    if (cameraDevice?.nativeId) {
      const device = this.discoveredDevices.get(cameraDevice.nativeId);
      if (device) {
        await this.api.deviceManager.pushDiscoveredCameras([
          {
            id: device.id,
            name: device.name,
            model: device.model,
            address: device.onvif.hostname,
          },
        ]);
      }
    }

    this.existingCameras.delete(cameraId);
  }

  public async onDiscoverCameras(): Promise<DiscoveredCamera[]> {
    try {
      const devices = (await Discovery.probe({ timeout: 5000, resolve: true })) as Onvif[];

      for (const device of devices) {
        await this.processDiscoveredDevice(device);
      }
    } catch (error) {
      this.logger.error('ONVIF discovery scan failed:', error);
    }

    const discovered: DiscoveredCamera[] = [];
    for (const [discoveredId, device] of this.discoveredDevices) {
      if (!this.isAdopted(discoveredId, device)) {
        discovered.push({
          id: device.id,
          name: device.name,
          model: device.model,
          address: device.onvif.hostname,
        });
      }
    }

    return discovered;
  }

  public async onGetCameraSettings(_camera: DiscoveredCamera): Promise<JsonSchemaWithoutCallbacks[]> {
    return [
      {
        type: 'string',
        key: 'username',
        title: 'Username',
        description: "Username for the camera's ONVIF account.",
        required: true,
      },
      {
        type: 'string',
        format: 'password',
        key: 'password',
        title: 'Password',
        description: "Password for the camera's ONVIF account.",
        required: true,
      },
    ];
  }

  public async onAdoptCamera(camera: DiscoveredCamera, settings: Record<string, unknown>): Promise<CameraConfig> {
    const device = this.discoveredDevices.get(camera.id);

    if (!device?.onvif) {
      throw new Error('ONVIF device instance not found');
    }

    const onvif = device.onvif;
    const username = settings.username as string;
    const password = settings.password as string;

    if (!username || !password) {
      throw new Error('Username and password are required');
    }

    onvif.username = username;
    onvif.password = password;

    this.logger.log(`Connecting to ONVIF device: ${camera.name}...`);
    await onvif.connect();

    const deviceInfo = await onvif.device.getDeviceInformation();
    const cameraName = deviceInfo?.model ? `${deviceInfo.manufacturer ?? 'ONVIF'} ${deviceInfo.model}` : camera.name;

    const media = await onvif.media.getMediaSources();

    if (media.sources.length === 0) {
      throw new Error('Failed to get any stream URI from ONVIF device');
    }

    this.logger.log(`ONVIF device connected: ${cameraName} (${media.sources.length} stream(s))`);

    const config: CameraConfig = {
      name: cameraName,
      nativeId: camera.id,
      info: {
        manufacturer: deviceInfo?.manufacturer,
        model: deviceInfo?.model,
        serialNumber: deviceInfo?.serialNumber,
        firmwareVersion: deviceInfo?.firmwareVersion,
      },
      sources: [],
    };

    if (media.high) {
      const safeName = media.high.profileName.toLowerCase().replace(/[^a-z0-9_]/g, '_');
      config.sources.push({
        name: safeName,
        role: 'high-resolution',
        urls: [this.embedCredentials(media.high.streamUri, username, password)],
        useForSnapshot: media.snapshot === media.high && !!media.high.snapshotUri,
        hotMode: true,
        preload: true,
      });
    }

    if (media.mid) {
      const safeName = media.mid.profileName.toLowerCase().replace(/[^a-z0-9_]/g, '_');
      config.sources.push({
        name: safeName,
        role: 'mid-resolution',
        urls: [this.embedCredentials(media.mid.streamUri, username, password)],
        useForSnapshot: false,
        hotMode: false,
        preload: false,
      });
    }

    if (media.low) {
      const safeName = media.low.profileName.toLowerCase().replace(/[^a-z0-9_]/g, '_');
      config.sources.push({
        name: safeName,
        role: 'low-resolution',
        urls: [this.embedCredentials(media.low.streamUri, username, password)],
        useForSnapshot: false,
        hotMode: false,
        preload: false,
      });
    }

    if (media.snapshot?.snapshotUri) {
      config.sources.push({
        name: 'snapshot',
        role: 'snapshot',
        urls: [this.embedCredentials(media.snapshot.snapshotUri, username, password)],
        useForSnapshot: false,
        hotMode: false,
        preload: false,
      });
    } else if (media.snapshot?.isSnapshot) {
      // a JPEG RTSP stream as snapshot fallback, e.g. Tapo
      const safeName = media.snapshot.profileName.toLowerCase().replace(/[^a-z0-9_]/g, '_');
      config.sources.push({
        name: safeName,
        role: 'snapshot',
        urls: [this.embedCredentials(media.snapshot.streamUri, username, password)],
        useForSnapshot: false,
        hotMode: false,
        preload: false,
      });
    }

    device.username = username;
    device.password = password;

    return config;
  }

  private async initializeCamera(camera: CameraDevice, initialCredentials?: { username: string; password: string; url: string }): Promise<void> {
    const onvifCamera = new OnvifCamera(camera, this.logger);
    this.cameras.set(camera.id, onvifCamera);
    await onvifCamera.initialize(initialCredentials);
  }

  private isAdopted(discoveredId: string, device: OnvifDiscoveredDevice): boolean {
    for (const camera of this.existingCameras.values()) {
      if (camera.nativeId === discoveredId) {
        return true;
      }
    }

    const endpoint = `${device.onvif.hostname}:${device.onvif.port}`;
    for (const onvifCamera of this.cameras.values()) {
      const url = onvifCamera.storage.values.url;
      if (!url) {
        continue;
      }

      try {
        const { hostname, port } = onvifEndpoint(url);
        if (`${hostname}:${port}` === endpoint) {
          return true;
        }
      } catch {
        // ignore
      }
    }

    return false;
  }

  private async stop(): Promise<void> {
    for (const onvifCamera of this.cameras.values()) {
      onvifCamera.destroy();
    }
    this.cameras.clear();
  }

  private async processDiscoveredDevice(device: Onvif): Promise<void> {
    if (isCameraUiExport(device.discoveryInfo)) {
      return;
    }

    const id = device.urn ?? `onvif-${device.hostname}-${device.port}`;

    if (this.discoveredDevices.has(id)) {
      return;
    }

    for (const [existingId, existing] of this.discoveredDevices) {
      if (existing.onvif.hostname === device.hostname && existing.onvif.port === device.port) {
        this.discoveredDevices.delete(existingId);
      }
    }

    // discoveryInfo comes from WS-Discovery and needs no authentication
    const discoveryInfo = device.discoveryInfo;
    const infoName = discoveryInfo?.name?.trim();
    const infoHardware = discoveryInfo?.hardware?.trim();

    let name: string;
    if (infoName && infoHardware) {
      if (infoName === infoHardware) {
        name = infoName;
      } else if (infoName.includes(infoHardware)) {
        name = infoName;
      } else if (infoHardware.includes(infoName)) {
        name = infoHardware;
      } else {
        name = `${infoName} ${infoHardware}`;
      }
    } else if (infoHardware) {
      name = infoHardware;
    } else if (infoName) {
      name = infoName;
    } else {
      name = `ONVIF (${device.hostname})`;
    }

    const model = infoHardware;

    this.discoveredDevices.set(id, {
      id,
      name,
      model,
      onvif: device,
      urn: device.urn,
    });
  }

  private embedCredentials(uri: string, username: string, password: string): string {
    try {
      const url = new URL(uri);
      url.username = encodeURIComponent(username);
      url.password = encodeURIComponent(password);
      return url.toString();
    } catch {
      const protocol = uri.split('://')[0];
      const rest = uri.substring(protocol.length + 3);
      return `${protocol}://${encodeURIComponent(username)}:${encodeURIComponent(password)}@${rest}`;
    }
  }
}

function isCameraUiExport(info: DiscoveryInfo | undefined): boolean {
  return info?.hardware === GO2RTC || (info?.name === GO2RTC && info.location === 'github');
}
