import { UnitSystem } from '@camera.ui/sdk';
import { randomBytes } from 'node:crypto';

import { advertiserOf } from '../constants.js';
import { Accessory, AccessoryEventTypes, AccessoryInfo, Bridge, Categories, Characteristic, IdentifierCache, Service, uuid } from '../hap.js';
import * as mac from '../utils/mac.js';
import { ServiceNameStore } from '../utils/serviceNames.js';
import { filterBindAddresses, followInstance, isBatteryInfo, showSetupCodeWhileUnpaired, waitForPublish } from '../utils/utils.js';
import { BridgedAccessory } from './bridgedAccessory.js';
import { isBridgeable } from './sensorAccessory.js';

import type { DeviceStorage, Disposable, LoggerService, PluginAPI, SensorLike } from '@camera.ui/sdk';
import type { MacAddress, MDNSAdvertiser, PublishInfo } from '../hap.js';
import type HomeKit from '../index.js';
import type { BridgedDeviceIdentity, PluginStorageValues } from '../types.js';
import type { ZoneSettings } from './sensorAccessory.js';

const DEVICE_SETTLE_MS = 3000;

export class SensorBridge {
  private api: PluginAPI;
  private logger: LoggerService;
  private storage: DeviceStorage<PluginStorageValues>;
  private publishedExternalAccessories: Map<MacAddress, Accessory>;

  private bridge?: Bridge;
  private bridgePort?: number;
  private started = false;
  private startup: Promise<void>;
  private settleStartup!: () => void;
  private published = false;
  private publishing?: Promise<void>;
  private republishing?: Promise<void>;

  private sensors = new Map<string, SensorLike>();
  private deviceSubscriptions = new Map<string, Disposable>();
  private accessories = new Map<string, BridgedAccessory>();
  private placements = new Map<string, string>();
  private pendingPlacements = new Set<string>();
  private placementTimer?: NodeJS.Timeout;
  private deviceIdentities: Record<string, BridgedDeviceIdentity> = {};
  private unitSystem = UnitSystem.Metric;
  private zoneSettings: ZoneSettings = {
    hidden: (zoneId) => this.storage.values.hiddenZones?.includes(zoneId) ?? false,
    setHidden: (zoneId, hidden) => {
      this.setZoneHidden(zoneId, hidden).catch((error) => this.logger.error('Could not save a hidden irrigation zone', error));
    },
  };

  private get advertiser(): MDNSAdvertiser {
    return advertiserOf(this.storage.values.bridgeAdvertiser);
  }

  constructor(platform: HomeKit) {
    this.api = platform.api;
    this.logger = platform.logger;
    this.storage = platform.storage;
    this.publishedExternalAccessories = platform.publishedExternalAccessories;
    this.startup = new Promise((resolve) => {
      this.settleStartup = resolve;
    });

    this.api.coreManager.onEvent.subscribe(({ type, data }) => {
      if (type !== 'unitSystemChanged') return;
      this.unitSystem = data.unitSystem;
      for (const entry of this.accessories.values()) entry.setUnitSystem(this.unitSystem);
    });
  }

  public get currentPort(): number | undefined {
    return this.bridgePort;
  }

  public async setupURI(): Promise<string> {
    await waitForPublish(this.startup, this.republishing, this.publishing);
    return this.published ? (this.bridge?.setupURI() ?? '') : '';
  }

  public async start(instanceId: string | undefined): Promise<void> {
    try {
      await this.settleIdentity(instanceId);
      // camera.ui before 2.5.2 has no unit system
      this.unitSystem = await this.api.coreManager.getUnitSystem().catch(() => UnitSystem.Metric);
      this.deviceIdentities = { ...this.storage.values.bridgeDevices };
      this.started = true;
      await this.publishBridge();
    } finally {
      this.settleStartup();
    }
  }

  public async addSensor(sensor: SensorLike): Promise<void> {
    if (this.sensors.has(sensor.id)) {
      return;
    }

    this.sensors.set(sensor.id, sensor);

    // camera.ui before 2.5.2 hands out sensors without device events
    const subscription = sensor.onDeviceInfoChanged?.subscribe(() => this.queuePlacement(sensor.id));
    if (subscription) {
      this.deviceSubscriptions.set(sensor.id, subscription);
    }

    if (!this.started) {
      return;
    }

    // the sensors of a new device register one by one, its main sensor is known once all are there
    if (this.published && sensor.deviceInfo && !this.deviceIdentities[sensor.deviceInfo.id]) {
      this.queuePlacement(sensor.id);
      return;
    }

    await this.syncSensor(sensor.id);
  }

  public async removeSensor(sensorId: string): Promise<void> {
    this.sensors.delete(sensorId);
    this.deviceSubscriptions.get(sensorId)?.dispose();
    this.deviceSubscriptions.delete(sensorId);
    this.pendingPlacements.delete(sensorId);

    if (this.publishing) {
      await this.publishing;
    }

    this.unplace(sensorId);
  }

  public forget(sensorId: string): Promise<void> {
    return this.setZoneHidden(sensorId, false);
  }

  public republish(reset?: boolean): Promise<void> {
    const run = this.runRepublish(reset);
    this.republishing = run.catch(() => {});
    return run;
  }

  public async teardown(destroy?: boolean): Promise<void> {
    if (this.publishing) {
      await this.publishing.catch(() => {});
    }
    await this.stopBridge(destroy);
  }

  private async stopBridge(destroy?: boolean): Promise<void> {
    const wasPublished = this.published;
    this.published = false;

    if (this.bridge) {
      const bridge = this.bridge;
      try {
        if (destroy) {
          this.logger.log('Removing bridge...');
          await bridge.destroy();
        } else if (wasPublished) {
          this.logger.log('Stopping bridge...');
          await bridge.unpublish();
        }
      } finally {
        clearTimeout(this.placementTimer);
        this.pendingPlacements.clear();
        for (const entry of this.accessories.values()) {
          entry.dispose();
        }
        this.accessories.clear();
        this.placements.clear();

        bridge.removeAllListeners();
        this.bridge = undefined;
        if (destroy) {
          this.bridgePort = undefined;
        }

        const advertiseAddress = await this.storage.getValue<string>('bridgeAdvertiseAddress');
        if (this.publishedExternalAccessories.get(advertiseAddress!) === bridge) {
          this.publishedExternalAccessories.delete(advertiseAddress!);
        }
      }
    }
  }

  private async settleIdentity(instanceId: string | undefined): Promise<void> {
    await followInstance(this.storage, instanceId, async () => {
      await this.renewIdentity(true);
      this.logger.attention('camera.ui runs on a copy of another server, so the bridge has a new identity. Pair it again in the Home app.');
    });

    if (!this.storage.values.bridgeRepublishId && !AccessoryInfo.load(generateBridgeAddress(''))?.paired()) {
      await this.renewIdentity(false);
    }

    if (!this.storage.values.bridgePin) {
      await this.storage.setValue('bridgePin', mac.randomPinCode());
    }
  }

  private async renewIdentity(newPin: boolean): Promise<void> {
    Accessory.cleanupAccessoryData(generateBridgeAddress(this.storage.values.bridgeRepublishId));
    await this.storage.setValue('bridgeRepublishId', randomBytes(8).toString('hex'));
    if (newPin) {
      await this.storage.setValue('bridgePin', mac.randomPinCode());
    }
  }

  private async syncSensor(sensorId: string): Promise<void> {
    if (this.publishing) {
      await this.publishing;
    }

    if (!this.published) {
      await this.publishBridge();
      return;
    }

    this.place([sensorId]);
  }

  private queuePlacement(sensorId: string): void {
    this.pendingPlacements.add(sensorId);
    clearTimeout(this.placementTimer);
    this.placementTimer = setTimeout(() => {
      this.flushPlacements().catch((error) => this.logger.error('Could not update the bridged sensors', error));
    }, DEVICE_SETTLE_MS);
  }

  private async flushPlacements(): Promise<void> {
    const sensorIds = [...this.pendingPlacements];
    this.pendingPlacements.clear();

    if (this.publishing) {
      await this.publishing;
    }

    // an unpublished bridge places every sensor when it publishes
    if (this.published) {
      this.place(sensorIds);
    }
  }

  private place(sensorIds: string[]): void {
    // every sensor leaves its old accessory first, so a device can take over the accessory of its main sensor
    const targets = sensorIds.map((sensorId) => {
      const sensor = this.sensors.get(sensorId);
      return { sensorId, sensor, key: sensor && isBridgeable(sensor) ? accessoryKey(sensor) : undefined };
    });

    for (const { sensorId, key } of targets) {
      if (this.placements.get(sensorId) !== key) {
        this.unplace(sensorId);
      }
    }

    for (const { sensor, key } of targets) {
      if (sensor && key) {
        this.attach(sensor, key);
      }
    }
  }

  private attach(sensor: SensorLike, key: string): void {
    this.placements.set(sensor.id, key);

    const existing = this.accessories.get(key);
    if (existing) {
      existing.set(sensor);
      return;
    }

    // a battery waits for a sensor of its device, an accessory with only a battery shows nothing in Home
    if (isBatteryInfo(sensor)) {
      return;
    }

    const identity = this.identity(sensor);
    const names = new ServiceNameStore(this.storage, this.logger, identity.seed);
    const entry = new BridgedAccessory(this.accessoryUUID(identity.seed), identity.anchor, sensor, this.logger, this.unitSystem, this.zoneSettings, names);
    for (const [sensorId, placedKey] of this.placements) {
      const waiting = this.sensors.get(sensorId);
      if (placedKey === key && waiting && waiting !== sensor) {
        entry.set(waiting);
      }
    }
    this.accessories.set(key, entry);
    this.bridge?.addBridgedAccessory(entry.accessory, !this.published);
    this.logger.debug(`Added bridged accessory: ${entry.accessory.displayName}`);
  }

  private unplace(sensorId: string): void {
    const key = this.placements.get(sensorId);
    const entry = key ? this.accessories.get(key) : undefined;
    this.placements.delete(sensorId);
    if (!key || !entry) {
      return;
    }

    entry.delete(sensorId);
    if (entry.size && !entry.batteryOnly) {
      return;
    }

    this.accessories.delete(key);
    this.bridge?.removeBridgedAccessory(entry.accessory);
    entry.dispose();
    this.logger.debug(`Removed bridged accessory: ${entry.accessory.displayName}`);
  }

  private identity(sensor: SensorLike): BridgedDeviceIdentity {
    const device = sensor.deviceInfo;
    if (!device) {
      const taken = Object.values(this.deviceIdentities).some((identity) => identity.seed === `sensor-${sensor.id}`);
      return { seed: taken ? `sensor-${sensor.id}-alone` : `sensor-${sensor.id}`, anchor: sensor.id };
    }

    const stored = this.deviceIdentities[device.id];
    if (stored) {
      return stored;
    }

    // the main sensor keeps its room and automations in the accessory it had alone
    const members = [...this.sensors.values()].filter((member) => member.deviceInfo?.id === device.id && isBridgeable(member));
    const main = members.find((member) => member.primary) ?? sensor;
    const takeOver = this.hadOwnAccessory(main.id) && !this.isLive(`sensor-${main.id}`);
    const identity: BridgedDeviceIdentity = takeOver ? { seed: `sensor-${main.id}`, anchor: main.id } : { seed: `device-${device.id}` };

    this.deviceIdentities = { ...this.deviceIdentities, [device.id]: identity };
    this.storage.setInternalValue('bridgeDevices', this.deviceIdentities).catch((error) => {
      this.logger.error('Could not save the HomeKit accessory of a sensor device', error);
    });
    return identity;
  }

  private hadOwnAccessory(sensorId: string): boolean {
    const cache = IdentifierCache.load(generateBridgeAddress(this.storage.values.bridgeRepublishId));
    return cache?.getCache(this.accessoryUUID(`sensor-${sensorId}`)) !== undefined;
  }

  private isLive(seed: string): boolean {
    const accessoryUUID = this.accessoryUUID(seed);
    return [...this.accessories.values()].some((entry) => entry.accessory.UUID === accessoryUUID);
  }

  private accessoryUUID(seed: string): string {
    return uuid.generate(`${this.storage.values.bridgeRepublishId}-${seed}`);
  }

  private async setZoneHidden(zoneId: string, hidden: boolean): Promise<void> {
    const zones = this.storage.values.hiddenZones ?? [];
    if (zones.includes(zoneId) === hidden) return;
    const next = hidden ? [...zones, zoneId] : zones.filter((id) => id !== zoneId);
    await this.storage.setInternalValue('hiddenZones', next.length ? next : undefined);
  }

  private async runRepublish(reset?: boolean): Promise<void> {
    if (reset) {
      await this.storage.setValue('bridgeRepublishId', randomBytes(8).toString('hex'));
      await this.storage.setValue('bridgePin', mac.randomPinCode());
    }
    await this.teardown(reset);

    if (this.started) {
      await this.publishBridge(!reset);
    }
  }

  private publishBridge(republish?: boolean): Promise<void> {
    this.publishing ??= this.runPublishBridge(republish).finally(() => {
      this.publishing = undefined;
    });
    return this.publishing;
  }

  private async runPublishBridge(republish?: boolean): Promise<void> {
    if (this.published) {
      return;
    }

    try {
      const bridgePin = await this.storage.getValue<string>('bridgePin');
      const advertiseAddress = await this.storage.getValue<string>('bridgeAdvertiseAddress');
      const portOverride = this.storage.values.bridgePortOverride;

      if (this.publishedExternalAccessories.has(advertiseAddress!)) {
        throw new Error('Bridge experienced an address collision.');
      }

      this.logger.log(`${republish ? 'Republishing' : 'Publishing'} bridge (${this.advertiser})`);

      this.setupBridge();

      this.bridge!.on(AccessoryEventTypes.LISTENING, (port: number) => {
        this.bridgePort = port;
        this.logger.debug(`Bridge is running on port ${port}`);
      });
      showSetupCodeWhileUnpaired(this.bridge!, this.logger, 'the bridge', bridgePin!);

      const configured = await this.api.coreManager.getServerAddresses();
      const addresses = filterBindAddresses(configured, this.logger);
      const bind = addresses.length ? addresses : ['0.0.0.0'];
      if (!configured.length) {
        this.logger.attention(
          'No server addresses are set. If live streams stutter or fail, pick your wired LAN address in Settings > Remote access > Network or, on a worker, in Workers.',
        );
      }

      const port = portOverride === 0 && this.bridgePort === undefined ? undefined : portOverride || this.bridgePort;

      const publishInfo: PublishInfo = {
        username: advertiseAddress!,
        pincode: bridgePin!,
        category: Categories.BRIDGE,
        port,
        bind,
        addIdentifyingMaterial: true,
        advertiser: this.advertiser,
      };

      await this.bridge!.publish(publishInfo);

      this.publishedExternalAccessories.set(advertiseAddress!, this.bridge!);
      this.published = true;
    } catch (error) {
      this.logger.error('Error publishing bridge', error);
      await this.stopBridge(true);
    }
  }

  private setupBridge(): void {
    const republishId = this.storage.values.bridgeRepublishId;
    // no dot in the name, ciao splits the mDNS name at dots and the bridge becomes undiscoverable
    const bridge = new Bridge('camera ui Bridge', uuid.generate(`${republishId}-cameraui-bridge`));

    const accessoryInformation = bridge.getService(Service.AccessoryInformation);
    accessoryInformation?.setCharacteristic(Characteristic.Manufacturer, 'camera.ui');
    accessoryInformation?.setCharacteristic(Characteristic.Model, 'camera.ui Bridge');

    this.bridge = bridge;
    this.place([...this.sensors.keys()]);
  }
}

export function generateBridgeAddress(republishId: string): MacAddress {
  return mac.generate(`${republishId}-cameraui-bridge`);
}

function accessoryKey(sensor: SensorLike): string {
  return sensor.deviceInfo ? `device:${sensor.deviceInfo.id}` : `sensor:${sensor.id}`;
}
