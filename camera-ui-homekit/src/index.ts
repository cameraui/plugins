import './crypto.js';

import { API_EVENT, BasePlugin, Disposable } from '@camera.ui/sdk';
import { randomBytes } from 'node:crypto';
import { resolve } from 'node:path';
import { HAPStorage } from './hap.js';

import { generateBridgeAddress, SensorBridge } from './bridge/bridge.js';
import { CameraAccessory } from './camera/accessory.js';
import { advertiserOf, baseAdvertiser } from './constants.js';
import { TelevisionAccessory } from './television/accessory.js';
import { PluginHapStorage } from './utils/hap-storage.js';
import * as mac from './utils/mac.js';
import { isBatteryInfo, isDoorbellTrigger, isLightControl, isMediaPlayerControl, isMotionSensor, isSirenControl } from './utils/utils.js';

import type { CameraDevice, DeviceStorage, JsonSchema, LoggerService, PluginAPI, SensorLike } from '@camera.ui/sdk';
import type { Accessory, MacAddress } from './hap.js';
import type { PluginStorageValues } from './types.js';

export default class HomeKit extends BasePlugin<PluginStorageValues> {
  public publishedExternalAccessories = new Map<MacAddress, Accessory>();
  public televisionGroups = new Map<string, string>();
  public readonly launched: Promise<boolean>;

  private readonly cameras = new Map<string, CameraDevice>();
  private accessories = new Map<string, CameraAccessory>();
  private televisions = new Map<string, TelevisionAccessory>();

  private sensorBridge = new SensorBridge(this);
  private consumedSensors = new Map<string, SensorLike>();
  private sensorRoutes = new Map<string, { target: 'bridge' | 'cameras'; cameraIds: string[] }>();
  private routeSubscriptions = new Map<string, Disposable>();
  private pending = new Map<string, Promise<void>>();
  private instanceIdLookup?: Promise<string | undefined>;
  private settleLaunch!: (launched: boolean) => void;

  constructor(logger: LoggerService, api: PluginAPI, storage: DeviceStorage<PluginStorageValues>) {
    super(logger, api, storage);

    this.launched = new Promise((resolve) => {
      this.settleLaunch = resolve;
    });

    const legacyDir = resolve(this.api.storagePath, 'accessories');
    // camera.ui before 2.4.0 has no synchronous writes, HAP keeps its files there
    if (typeof storage.setInternalValueSync === 'function') {
      HAPStorage.setCustomStorage(new PluginHapStorage(storage, legacyDir, logger));
    } else {
      HAPStorage.setCustomStoragePath(legacyDir);
    }

    this.api.on(API_EVENT.FINISH_LAUNCHING, this.start.bind(this));
    this.api.on(API_EVENT.SHUTDOWN, this.stop.bind(this));
  }

  get storageSchema(): JsonSchema[] {
    return [
      {
        type: 'string',
        key: 'bridgeQrCode',
        group: 'Bridge',
        title: 'QR Code',
        description: 'Scan in the Home app to pair the bridge. Standalone sensors appear as accessories behind it.',
        format: 'qrCode',
        readonly: true,
        onGet: async () => {
          return this.sensorBridge.setupURI();
        },
      },
      {
        type: 'string',
        key: 'bridgePin',
        group: 'Bridge',
        title: 'PIN',
        description: 'Manual pairing code for the Home app.',
        store: true,
        readonly: true,
        onGet: async () => {
          return this.storage.values.bridgePin ?? '';
        },
      },
      {
        type: 'number',
        key: 'bridgePort',
        group: 'Bridge',
        title: 'Port',
        description: 'Network port the bridge currently uses.',
        readonly: true,
        onGet: async () => {
          return this.sensorBridge.currentPort;
        },
      },
      {
        type: 'number',
        key: 'bridgePortOverride',
        group: 'Bridge',
        title: 'Override Port',
        description: 'Force a fixed port (0 = automatic).',
        store: true,
        required: false,
        defaultValue: 0,
        minimum: 0,
        maximum: 65535,
        onSet: async () => {
          await this.sensorBridge.republish();
        },
      },
      {
        type: 'string',
        key: 'bridgeAdvertiser',
        group: 'Bridge',
        title: 'mDNS advertiser',
        description: 'Backend used to announce the bridge and the TVs on the network.',
        store: true,
        defaultValue: baseAdvertiser[0],
        enum: baseAdvertiser,
        onSet: async (newAdvertiser: any) => {
          const advertiser = advertiserOf(newAdvertiser);
          this.logger.log('Changing bridge mDNS advertiser to:', advertiser);
          await Promise.all([this.sensorBridge.republish(), ...Array.from(this.televisions.values()).map((television) => television.republish())]);
        },
      },
      {
        type: 'string',
        key: 'bridgeAdvertiseAddress',
        title: 'Bridge Username',
        description: 'Generated bridge MAC address.',
        readonly: true,
        hidden: true,
        onGet: async () => {
          return generateBridgeAddress(this.storage.values.bridgeRepublishId);
        },
      },
      {
        type: 'string',
        key: 'bridgeRepublishId',
        title: 'Bridge Republish ID',
        description: 'Internal ID used when republishing the bridge.',
        store: true,
        hidden: true,
        defaultValue: '',
      },
      {
        type: 'button',
        title: 'Reset Bridge Pairing',
        key: 'bridgeReset',
        group: 'Bridge',
        description: 'Unpair the bridge and generate a new pairing code.',
        color: 'danger',
        onSet: async () => {
          this.logger.log('Reset bridge pairing...');
          await this.storage.setValue('bridgeRepublishId', randomBytes(8).toString('hex'));
          await this.storage.setValue('bridgePin', mac.randomPinCode());
          await this.sensorBridge.republish(true);
        },
      },
    ];
  }

  public instanceId(): Promise<string | undefined> {
    this.instanceIdLookup ??= this.fetchInstanceId();
    return this.instanceIdLookup;
  }

  public async configureCameras(cameras: CameraDevice[]): Promise<void> {
    for (const camera of cameras) {
      this.configureCamera(camera);
    }
  }

  public onCameraAdded(camera: CameraDevice): Promise<void> {
    return this.serialize(camera.id, async () => {
      await this.configureCamera(camera);
      this.attachRoutedSensors(camera.id);
    });
  }

  public onCameraReleased(cameraId: string): Promise<void> {
    return this.serialize(cameraId, () => this.removeCamera(cameraId));
  }

  public async configureSensors(sensors: SensorLike[]): Promise<void> {
    for (const sensor of sensors) {
      await this.onSensorAdded(sensor);
    }
  }

  public onSensorAdded(sensor: SensorLike): Promise<void> {
    return this.serialize(sensor.id, () => this.trackSensor(sensor));
  }

  public onSensorReleased(sensorId: string): Promise<void> {
    return this.serialize(sensorId, async () => {
      this.routeSubscriptions.get(sensorId)?.dispose();
      this.routeSubscriptions.delete(sensorId);
      this.consumedSensors.delete(sensorId);
      const television = this.televisions.get(sensorId);
      this.televisions.delete(sensorId);
      await television?.remove();
      await this.unrouteSensor(sensorId);
      await this.sensorBridge.forget(sensorId);
    });
  }

  private async start(): Promise<void> {
    this.settleLaunch(true);
    await this.sensorBridge.start(await this.instanceId());
  }

  private async stop(): Promise<void> {
    this.settleLaunch(false);

    for (const sub of this.routeSubscriptions.values()) {
      sub.dispose();
    }
    this.routeSubscriptions.clear();

    await Promise.all([
      this.sensorBridge.teardown(),
      ...Array.from(this.accessories.values()).map((accessory) => accessory.teardown()),
      ...Array.from(this.televisions.values()).map((television) => television.teardown()),
    ]);
  }

  private serialize(id: string, task: () => Promise<void>): Promise<void> {
    // camera.ui does not wait for a release, an add of the same id right after must not overtake it
    const run = (this.pending.get(id) ?? Promise.resolve()).then(task);
    const settled = run.catch(() => {});
    this.pending.set(id, settled);
    settled.then(() => {
      if (this.pending.get(id) === settled) this.pending.delete(id);
    });
    return run;
  }

  private async fetchInstanceId(): Promise<string | undefined> {
    try {
      return (await this.api.coreManager.getInstanceId()) || undefined;
    } catch {
      // camera.ui before 2.4.0 has no instance id
      return undefined;
    }
  }

  private async configureCamera(cameraDevice: CameraDevice): Promise<void> {
    const cameraAccessory = new CameraAccessory(this, cameraDevice);
    this.cameras.set(cameraDevice.id, cameraDevice);
    this.accessories.set(cameraDevice.id, cameraAccessory);
  }

  private async removeCamera(cameraId: string) {
    const cameraDevice = this.cameras.get(cameraId);

    if (cameraDevice) {
      await this.accessories.get(cameraId)?.teardown(true);

      this.cameras.delete(cameraId);
      this.accessories.delete(cameraId);
    }
  }

  private async trackSensor(sensor: SensorLike): Promise<void> {
    if (this.consumedSensors.has(sensor.id)) {
      return;
    }

    this.consumedSensors.set(sensor.id, sensor);

    // a TV is an accessory of its own and ignores camera assignments
    if (isMediaPlayerControl(sensor)) {
      const television = new TelevisionAccessory(this, sensor);
      this.televisions.set(sensor.id, television);
      await television.update();
      return;
    }

    const subscriptions = [
      sensor.onAssignmentChanged.subscribe(() => {
        this.reroute(sensor);
      }),
    ];
    // a battery moves to the accessory of the device it joins
    const deviceSubscription = isBatteryInfo(sensor)
      ? sensor.onDeviceInfoChanged?.subscribe(() => {
          if ((this.sensorRoutes.get(sensor.id)?.target === 'cameras') !== isCameraBattery(sensor)) {
            this.reroute(sensor);
          }
        })
      : undefined;
    if (deviceSubscription) {
      subscriptions.push(deviceSubscription);
    }
    this.routeSubscriptions.set(sensor.id, new Disposable(() => subscriptions.forEach((subscription) => subscription.dispose())));

    await this.routeSensor(sensor);
  }

  private reroute(sensor: SensorLike): Promise<void> {
    return this.serialize(sensor.id, async () => {
      if (this.consumedSensors.get(sensor.id) === sensor) await this.routeSensor(sensor);
    });
  }

  private async routeSensor(sensor: SensorLike): Promise<void> {
    await this.unrouteSensor(sensor.id);

    const cameraHardware = (isLightControl(sensor) || isSirenControl(sensor)) && sensor.assignmentLocked;

    if (isCameraBattery(sensor) || cameraHardware || (isDoorbellTrigger(sensor) && sensor.assignedCameraIds.length)) {
      const cameraIds = [...sensor.assignedCameraIds];
      for (const cameraId of cameraIds) {
        this.accessories.get(cameraId)?.attachSensor(sensor);
      }
      this.sensorRoutes.set(sensor.id, { target: 'cameras', cameraIds });
      return;
    }

    if (isMotionSensor(sensor) && sensor.assignedCameraIds.length) {
      return;
    }

    this.sensorRoutes.set(sensor.id, { target: 'bridge', cameraIds: [] });
    await this.sensorBridge.addSensor(sensor);
  }

  private async unrouteSensor(sensorId: string): Promise<void> {
    const route = this.sensorRoutes.get(sensorId);
    if (!route) {
      return;
    }

    this.sensorRoutes.delete(sensorId);

    if (route.target === 'bridge') {
      await this.sensorBridge.removeSensor(sensorId);
    } else {
      for (const cameraId of route.cameraIds) {
        this.accessories.get(cameraId)?.detachSensor(sensorId);
      }
    }
  }

  private attachRoutedSensors(cameraId: string): void {
    for (const [sensorId, route] of this.sensorRoutes) {
      if (route.target !== 'cameras' || !route.cameraIds.includes(cameraId)) {
        continue;
      }

      const sensor = this.consumedSensors.get(sensorId);
      if (sensor) {
        this.accessories.get(cameraId)?.attachSensor(sensor);
      }
    }
  }
}

function isCameraBattery(sensor: SensorLike): boolean {
  return isBatteryInfo(sensor) && (sensor.assignmentLocked || !sensor.deviceInfo);
}
