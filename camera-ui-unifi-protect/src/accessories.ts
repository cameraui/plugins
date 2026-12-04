import { ButtonPress, ButtonTrigger, PresenceSensor, SensorType, TemperatureInfo } from '@camera.ui/sdk';

import {
  channelDevice,
  createDeviceSensor,
  discoverDevice,
  hasChannel,
  isDeviceModelKey,
  isHubButton,
  isPressedButton,
  nativeId,
  parseNativeId,
  pressOf,
  ProtectMotion,
} from './channels.js';
import { ProtectAlarm } from './controls.js';

import type { AdoptedSensor, DeviceInfo, DiscoveredSensor, Sensor } from '@camera.ui/sdk';
import type {
  ProtectChimeConfig,
  ProtectClient,
  ProtectFobConfig,
  ProtectLightConfig,
  ProtectNvrBootstrap,
  ProtectNvrConfig,
  ProtectNvrUserConfig,
  ProtectRelayConfig,
  ProtectSensorConfig,
  ProtectSirenConfig,
  RawPacket,
  TypedEvent,
} from 'unifi-protect';
import type { ChannelAddress, DeviceModelKey, DeviceSensor, ProtectDevice } from './channels.js';
import type { ControlContext } from './controls.js';
import type { ProtectArmMode, ProtectArmProfile, ProtectHubConfig, ProtectSpeakerConfig } from './types.js';

interface Inventory {
  sensors: ProtectSensorConfig[];
  lights: ProtectLightConfig[];
  relays: ProtectRelayConfig[];
  sirens: ProtectSirenConfig[];
  linkstations: ProtectHubConfig[];
  fobs: ProtectFobConfig[];
  chimes: ProtectChimeConfig[];
  speakers: ProtectSpeakerConfig[];
}

interface ProtectNvr {
  id: string;
  name: string;
  model: string;
  firmware: string;
  temperature?: number;
}

interface UserLocation {
  isAway?: boolean;
  latitude?: number | null;
  homeAwaySince?: number | null;
}

interface AdoptedEntry {
  address: ChannelAddress;
  sensor: Sensor<any, any, any>;
  update?: DeviceSensor['update'];
}

interface EventPayload {
  type?: string;
  metadata?: {
    lightId?: { text?: string };
    deviceId?: { text?: string };
    pin?: { text?: string };
    status?: { text?: string };
  };
}

const ALARM_KIND = 'alarm';
const CPU_TEMPERATURE_KIND = 'cpuTemperature';
const USER_KIND = 'user';
const HUB_BUTTON_EVENT = 'alarmHubButtonPress';
const ARM_PROFILE_EVENTS = ['armProfileCreated', 'armProfileUpdated', 'armProfileDeleted'];

export class ProtectAccessories {
  private readonly inventory = new Map<string, ProtectDevice>();
  private readonly adopted = new Map<string, AdoptedEntry>();
  private readonly users = new Map<string, ProtectNvrUserConfig>();
  private profiles: ProtectArmProfile[] = [];
  private armMode: ProtectArmMode = {};
  private nvr?: ProtectNvr;
  private loaded = false;
  private reachable = false;

  constructor(private readonly context: ControlContext) {}

  public discover(): DiscoveredSensor[] {
    if (!this.loaded) return [];
    const devices = [...this.inventory.values()].filter((device) => device.config.isAdopted).flatMap((device) => discoverDevice(device));
    return [...devices, ...this.discoverNvr(), ...this.discoverUsers()];
  }

  public adopt(record: AdoptedSensor): Sensor<any, any, any> | undefined {
    const entry = this.createEntry(record, parseNativeId(record.nativeId));
    if (!entry) return undefined;
    this.adopted.set(record.nativeId, entry);
    this.apply(entry);
    return entry.sensor;
  }

  public unadopt(nativeId: string): void {
    this.adopted.delete(nativeId);
  }

  public async connect(client: ProtectClient): Promise<void> {
    const [sirens, linkstations, speakers] = await Promise.all([
      this.list<ProtectSirenConfig>('/api/sirens'),
      this.list<ProtectHubConfig>('/api/linkstations'),
      this.list<ProtectSpeakerConfig>('/api/speakers'),
    ]);
    const inventory = {
      sensors: client.sensors.map((sensor) => sensor.config),
      lights: client.lights.map((light) => light.config),
      relays: client.relays.map((relay) => relay.config),
      sirens,
      linkstations,
      fobs: client.fobs.map((fob) => fob.config),
      chimes: client.chimes.map((chime) => chime.config),
      speakers,
    };
    await this.take(inventory, client.nvr.config, [...client.state.snapshot().users.values()]);
    this.setReachable(true);
  }

  public async load(bootstrap: ProtectNvrBootstrap): Promise<void> {
    const inventory = {
      ...bootstrap,
      linkstations: bootstrap.linkstations as unknown as ProtectHubConfig[],
      speakers: bootstrap.speakers as unknown as ProtectSpeakerConfig[],
    };
    await this.take(inventory, bootstrap.nvr, bootstrap.users);
    this.applyAll();
  }

  public setReachable(reachable: boolean): void {
    this.reachable = reachable;
    this.applyAll();
  }

  public onEvent(event: TypedEvent): void {
    if (event.kind !== 'buttonPressed') return;
    const press = pressOf(event.pressType);
    if (!press) {
      this.context.logger.debug(`Ignoring a ${event.pressType || 'unnamed'} press of ${event.button}, no kind of press camera.ui knows`);
      return;
    }
    for (const { address, sensor } of this.adopted.values()) {
      if (address.deviceId === event.deviceId && sensor instanceof ButtonTrigger && isPressedButton(address, event.button)) sensor.press(press);
    }
  }

  public onPacket({ header, payload }: RawPacket): void {
    const { modelKey, action, id } = header;
    if (isDeviceModelKey(modelKey)) {
      this.onDevicePacket(modelKey, action, id, payload);
    } else if (modelKey === 'nvr' && isRecord(payload)) {
      this.onNvrPacket(payload);
    } else if (modelKey === 'user') {
      this.onUserPacket(action, id, payload);
    } else if (modelKey === 'event' && action === 'add') {
      this.onEventPacket(payload as EventPayload);
    }
  }

  private async take(inventory: Inventory, nvr: ProtectNvrConfig, users: ProtectNvrUserConfig[]): Promise<void> {
    this.fill(inventory);
    this.users.clear();
    for (const user of users) this.users.set(user.id, user);
    this.nvr = {
      id: nvr.id,
      name: nvr.name ?? nvr.marketName,
      model: nvr.marketName,
      firmware: nvr.version,
      temperature: cpuTemperature(nvr.systemInfo?.cpu?.temperature),
    };
    this.armMode = nvr.armMode;
    await this.loadProfiles();
    this.loaded = true;
  }

  private fill(inventory: Inventory): void {
    this.inventory.clear();
    const add = (modelKey: DeviceModelKey, configs: { id: string }[]): void => {
      for (const config of configs) this.inventory.set(config.id, { modelKey, config } as ProtectDevice);
    };
    add('sensor', inventory.sensors);
    add('light', inventory.lights);
    add('relay', inventory.relays);
    add('siren', inventory.sirens);
    add('linkstation', inventory.linkstations);
    add('fob', inventory.fobs);
    add('chime', inventory.chimes);
    add('speaker', inventory.speakers);
  }

  private discoverNvr(): DiscoveredSensor[] {
    const nvr = this.nvr;
    if (!nvr) return [];
    const device = nvrDevice(nvr);
    const discovered: DiscoveredSensor[] = [];
    if (this.profiles.length) {
      discovered.push({ id: nativeId({ deviceId: nvr.id, kind: ALARM_KIND }), name: 'Alarm', type: SensorType.SecuritySystem, device, primary: true });
    }
    if (nvr.temperature !== undefined) {
      discovered.push({ id: nativeId({ deviceId: nvr.id, kind: CPU_TEMPERATURE_KIND }), name: 'CPU Temperature', type: SensorType.Temperature, device, primary: false });
    }
    return discovered;
  }

  private discoverUsers(): DiscoveredSensor[] {
    return [...this.users.values()]
      .filter((user) => sharesLocation(user))
      .map((user) => ({ id: nativeId({ deviceId: user.id, kind: USER_KIND }), name: user.name, type: SensorType.Presence }));
  }

  private onNvrPacket(payload: Record<string, unknown>): void {
    if (isRecord(payload.armMode)) this.armMode = { ...this.armMode, ...payload.armMode };
    const temperature = cpuTemperature(isRecord(payload.systemInfo) && isRecord(payload.systemInfo.cpu) ? payload.systemInfo.cpu.temperature : undefined);
    if (this.nvr && temperature !== undefined) this.nvr.temperature = temperature;
    for (const entry of this.adopted.values()) if (isNvrKind(entry.address.kind)) this.apply(entry);
  }

  private onUserPacket(action: string, id: string, payload: unknown): void {
    const user = this.users.get(id);
    if (action === 'add') this.users.set(id, payload as ProtectNvrUserConfig);
    else if (action === 'remove') this.users.delete(id);
    else if (user) this.users.set(id, merge(user, payload));
    for (const entry of this.adopted.values()) if (entry.address.kind === USER_KIND && entry.address.deviceId === id) this.apply(entry);
  }

  private onDevicePacket(modelKey: DeviceModelKey, action: string, id: string, payload: unknown): void {
    const device = this.inventory.get(id);
    if (action === 'add') this.inventory.set(id, { modelKey, config: payload } as ProtectDevice);
    else if (action === 'remove') this.inventory.delete(id);
    else if (device) this.inventory.set(id, { modelKey, config: merge(device.config, payload) } as ProtectDevice);
    for (const entry of this.adopted.values()) if (entry.address.deviceId === id) this.apply(entry);
  }

  private onEventPacket(event: EventPayload): void {
    const type = event.type ?? '';
    if (type === 'lightMotion') {
      const lightId = event.metadata?.lightId?.text;
      for (const { address, sensor } of this.adopted.values()) {
        if (address.deviceId === lightId && sensor instanceof ProtectMotion) sensor.pulse();
      }
    } else if (type === HUB_BUTTON_EVENT) {
      const { deviceId, pin, status } = event.metadata ?? {};
      if (status?.text !== 'alarm' || !pin?.text) return;
      for (const { address, sensor } of this.adopted.values()) {
        if (address.deviceId === deviceId?.text && sensor instanceof ButtonTrigger && isHubButton(address, pin.text)) sensor.press(ButtonPress.Single);
      }
    } else if (type === 'failedToArm') {
      for (const { sensor } of this.adopted.values()) if (sensor instanceof ProtectAlarm) sensor.failedToArm();
    } else if (ARM_PROFILE_EVENTS.includes(type)) {
      this.loadProfiles();
    }
  }

  private createEntry(record: AdoptedSensor, address: ChannelAddress): AdoptedEntry | undefined {
    const options = { nativeId: record.nativeId, capabilities: record.capabilities, propertySpecs: record.propertySpecs };
    if (record.type === SensorType.SecuritySystem) {
      const sensor = new ProtectAlarm(this.context, () => this.profiles, record.name, options);
      return { address, sensor };
    }
    if (address.kind === CPU_TEMPERATURE_KIND) return { address, sensor: new TemperatureInfo(record.name, options) };
    if (address.kind === USER_KIND) return { address, sensor: new PresenceSensor(record.name, options) };
    const created = createDeviceSensor(record.type, address, record.name, options, this.context);
    if (!created) {
      this.context.logger.warn(`Adopted sensor "${record.name}" is no UniFi Protect device this plugin knows, it stays disconnected`);
      return undefined;
    }
    return { address, ...created };
  }

  private applyAll(): void {
    for (const entry of this.adopted.values()) this.apply(entry);
  }

  private apply(entry: AdoptedEntry): void {
    const { address, sensor, update } = entry;
    if (!this.loaded) {
      sensor.setSourceState('unavailable');
      return;
    }
    if (isNvrKind(address.kind)) {
      this.applyNvr(entry);
      return;
    }
    if (address.kind === USER_KIND) {
      this.applyUser(entry);
      return;
    }
    const device = this.inventory.get(address.deviceId);
    if (!device || !hasChannel(device, address)) {
      sensor.setSourceState('removed');
      return;
    }
    sensor.setSourceState(this.reachable && device.config.state === 'CONNECTED' ? 'connected' : 'unavailable');
    sensor.setAddress(device.config.mac);
    const membership = channelDevice(device, address);
    sensor.setDeviceInfo(membership.device, { primary: membership.primary });
    update?.(device);
  }

  private applyNvr({ address, sensor }: AdoptedEntry): void {
    const nvr = this.nvr;
    if (nvr?.id !== address.deviceId) {
      sensor.setSourceState('removed');
      return;
    }
    sensor.setSourceState(this.reachable ? 'connected' : 'unavailable');
    sensor.setDeviceInfo(nvrDevice(nvr), { primary: address.kind === ALARM_KIND });
    if (sensor instanceof ProtectAlarm) sensor.sync(this.armMode);
    else if (sensor instanceof TemperatureInfo && nvr.temperature !== undefined) sensor.setCurrent(nvr.temperature);
  }

  private applyUser({ address, sensor }: AdoptedEntry): void {
    const user = this.users.get(address.deviceId);
    if (!user || !sharesLocation(user)) {
      sensor.setSourceState('removed');
      return;
    }
    sensor.setSourceState(this.reachable ? 'connected' : 'unavailable');
    if (sensor instanceof PresenceSensor) sensor.setDetected(!user.location?.isAway);
  }

  private async loadProfiles(): Promise<void> {
    this.profiles = (await this.list<ProtectArmProfile>('/api/arm/profiles')).map(({ id, name }) => ({ id, name }));
  }

  private async list<T>(path: string): Promise<T[]> {
    // consoles without alarm manager or these devices answer with an error
    try {
      return (await this.context.api(path, 'GET')).json<T[]>();
    } catch (error) {
      this.context.logger.debug(`UniFi Protect did not answer ${path}: ${error.message}`);
      return [];
    }
  }
}

function nvrDevice(nvr: ProtectNvr): DeviceInfo {
  return { id: nvr.id, name: nvr.name, manufacturer: 'Ubiquiti', model: nvr.model, firmware: nvr.firmware };
}

function cpuTemperature(value: unknown): number | undefined {
  // a console in a vm or container reports 0
  return typeof value === 'number' && value > 0 ? value : undefined;
}

function isNvrKind(kind: string): boolean {
  return kind === ALARM_KIND || kind === CPU_TEMPERATURE_KIND;
}

function sharesLocation(user: ProtectNvrUserConfig): boolean {
  // every user carries a default location, one the protect app reported has coordinates or a time
  const location = user.location as UserLocation | undefined;
  return typeof location?.latitude === 'number' || Boolean(location?.homeAwaySince);
}

function merge<T>(target: T, patch: unknown): T {
  if (!isRecord(target) || !isRecord(patch)) return patch as T;
  const merged: Record<string, unknown> = { ...target };
  for (const [key, value] of Object.entries(patch)) merged[key] = merge(merged[key], value);
  return merged as T;
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}
