import { AirPurifierProperty, AirQualityProperty, SensorType } from '@camera.ui/sdk';

import { HaAirQualityInfo, HaBatteryInfo } from './cameraSensors.js';
import { entityDevice } from './devices.js';
import { batteryEntity } from './integrations/generic.js';
import { domainOf } from './integrations/helpers.js';
import { entityUnit } from './mapping.js';

import type { AirQualityReading, DeviceInfo, Sensor } from '@camera.ui/sdk';
import type { HaRegistryEntry, HaState, Registry } from './types.js';

type PartSensor = Sensor<any, any, any> & {
  follow(parts: ReadonlySet<string>): void;
  apply(part: string, state: string, unit: string | undefined): void;
};

export interface DeviceSensorKind {
  type: SensorType;
  name: string;
  // a battery only comes along with something else of its device
  standalone: boolean;
  // the first of these parts the device has gives the sensor its address and availability
  anchors: readonly string[];
  partOf(registry: Registry, state: HaState): string | undefined;
  create(nativeId: string, name: string): PartSensor;
}

export type PurifierPart =
  AirPurifierProperty.FilterLife | AirPurifierProperty.FilterChange | AirPurifierProperty.ChildLock | 'filterTimeLeft' | 'filterRunTime' | 'filterLifeTime';

const AIR_QUALITY_CLASSES: Record<string, AirQualityReading> = {
  aqi: AirQualityProperty.Aqi,
  pm25: AirQualityProperty.Pm25,
  pm10: AirQualityProperty.Pm10,
  volatile_organic_compounds: AirQualityProperty.Voc,
  nitrogen_dioxide: AirQualityProperty.No2,
};

// Matter calls it a condition, Philips and Coway name the filter itself
const FILTER_LIFE_NAMES = ['filter_life', 'filter_condition', 'hepa_filter', 'active_carbon_filter', 'nanoprotect_filter', 'max2_filter'];

// ZHA and Zigbee2MQTT count how long the Starkvind filter has run
const FILTER_RUN_TIME_NAMES = ['filter_run_time', 'filter_age'];

// Tuya's share runs up or down depending on the device, it only shows that there is a filter
const FILTER_SIGN_NAMES = ['filter_utilization'];

const CHILD_LOCK_NAMES = ['child_lock', 'button_lock'];

const MINUTES_PER_UNIT: Record<string, number> = { s: 1 / 60, min: 1, minutes: 1, h: 60, d: 1440, w: 10080 };

const PURIFIER_SIGNS = new Set<PurifierPart>([AirPurifierProperty.FilterLife, 'filterTimeLeft', 'filterRunTime']);

// a HEPA and a carbon filter each report a life
const REPEATABLE_PURIFIER_PARTS: PurifierPart[] = [AirPurifierProperty.FilterLife, 'filterTimeLeft'];

export const PURIFIER_PARTS_KIND = { partOf: purifierPart, repeatable: REPEATABLE_PURIFIER_PARTS };

export const DEVICE_SENSOR_KINDS: readonly DeviceSensorKind[] = [
  {
    type: SensorType.Battery,
    name: 'Battery',
    standalone: false,
    anchors: ['level'],
    partOf: batteryPart,
    create: (nativeId, name) => new HaBatteryInfo(nativeId, new Set(), name),
  },
  {
    type: SensorType.AirQuality,
    name: 'Air Quality',
    standalone: true,
    anchors: Object.values(AIR_QUALITY_CLASSES),
    partOf: airQualityPart,
    create: (nativeId, name) => new HaAirQualityInfo(nativeId, name),
  },
];

export class DeviceSensor {
  public readonly sensor: PartSensor;

  private entities = new Map<string, string>();

  constructor(
    public readonly kind: DeviceSensorKind,
    public readonly nativeId: string,
    public readonly deviceId: string,
    name: string,
  ) {
    this.sensor = kind.create(nativeId, name);
    this.sensor.setSourceState('unavailable');
  }

  public get entityIds(): string[] {
    return [...this.entities.keys()];
  }

  public get anchorEntityId(): string | undefined {
    return anchorEntity(this.kind, this.entities);
  }

  public follow(entities: Map<string, string>): void {
    this.entities = entities;
    this.sensor.follow(new Set(entities.values()));
    const anchor = this.anchorEntityId;
    if (anchor) this.sensor.setAddress(anchor);
  }

  public apply(entityId: string, state: HaState | undefined): void {
    const part = this.entities.get(entityId);
    if (!part) return;
    const known = state !== undefined && state.state !== 'unavailable' && state.state !== 'unknown';
    if (entityId === this.anchorEntityId) this.sensor.setSourceState(known ? 'connected' : 'unavailable');
    if (!known) return;
    this.sensor.apply(part, state.state, entityUnit(state));
  }
}

export function deviceSensorId(kind: DeviceSensorKind, deviceId: string): string {
  return `${kind.type}:${deviceId}`;
}

export function parseDeviceSensorId(nativeId: string, type: SensorType): { kind: DeviceSensorKind; deviceId: string } | undefined {
  const kind = DEVICE_SENSOR_KINDS.find((candidate) => candidate.type === type);
  const prefix = `${type}:`;
  return kind && nativeId.startsWith(prefix) ? { kind, deviceId: nativeId.slice(prefix.length) } : undefined;
}

export function isDevicePartState(registry: Registry | undefined, state: HaState): boolean {
  if (!registry) return false;
  return DEVICE_SENSOR_KINDS.some((kind) => kind.partOf(registry, state) !== undefined) || purifierPart(registry, state) !== undefined;
}

export function partDevices(kind: DeviceSensorKind, registry: Registry, states: Iterable<HaState>): Set<string> {
  const deviceIds = new Set<string>();
  for (const state of states) {
    const deviceId = kind.partOf(registry, state) ? registry.byEntityId.get(state.entity_id)?.device_id : undefined;
    if (deviceId) deviceIds.add(deviceId);
  }
  return deviceIds;
}

export function deviceSensorEntities<T extends string>(
  kind: { partOf(registry: Registry, state: HaState): T | undefined; repeatable?: readonly T[] },
  registry: Registry,
  states: Iterable<HaState>,
  deviceId: string,
): Map<string, T> {
  const entities = new Map<string, T>();
  for (const state of states) {
    const part = registry.byEntityId.get(state.entity_id)?.device_id === deviceId ? kind.partOf(registry, state) : undefined;
    // one entity per part, a second one for the same reading stays out
    if (part && (kind.repeatable?.includes(part) || ![...entities.values()].includes(part))) entities.set(state.entity_id, part);
  }
  return entities;
}

export function deviceSensorDevice(kind: DeviceSensorKind, registry: Registry, entities: Map<string, string>): DeviceInfo | undefined {
  const anchor = anchorEntity(kind, entities);
  return entityDevice(registry, anchor ? registry.byEntityId.get(anchor) : undefined, kind.type)?.device;
}

export function anchorEntity(kind: DeviceSensorKind, entities: Map<string, string>): string | undefined {
  return kind.anchors.map((part) => [...entities].find(([, candidate]) => candidate === part)?.[0]).find(Boolean);
}

export function purifierDevices(registry: Registry, states: Iterable<HaState>): Set<string> {
  const fans = new Set<string>();
  const filters = new Set<string>();
  for (const state of states) {
    const entry = registry.byEntityId.get(state.entity_id);
    const deviceId = entry?.device_id;
    if (!deviceId) continue;
    if (domainOf(entry) === 'fan') fans.add(deviceId);
    if (isPurifierSign(registry, entry, state)) filters.add(deviceId);
  }
  return new Set([...fans].filter((deviceId) => filters.has(deviceId)));
}

export function purifierPart(registry: Registry, state: HaState): PurifierPart | undefined {
  const entry = registry.byEntityId.get(state.entity_id);
  if (!entry?.device_id) return undefined;
  if (isNamed(entry, 'switch', CHILD_LOCK_NAMES)) return AirPurifierProperty.ChildLock;
  if (isNamed(entry, 'binary_sensor', ['filter'])) return AirPurifierProperty.FilterChange;
  const unit = entityUnit(state);
  const timed = isTimeUnit(unit);
  // ZHA's configurable total for the run time
  if (isNamed(entry, 'number', ['filter_life_time'])) return timed ? 'filterLifeTime' : undefined;
  if (isNamed(entry, 'sensor', FILTER_RUN_TIME_NAMES)) return timed ? 'filterRunTime' : undefined;
  if (!isNamed(entry, 'sensor', FILTER_LIFE_NAMES)) return undefined;
  if (unit === '%') return AirPurifierProperty.FilterLife;
  // Tradfri, Dyson and Philips without a total count the life left in hours, Xiaomi in days
  return timed ? 'filterTimeLeft' : undefined;
}

export function filterMinutes(value: number, unit: string | undefined): number | undefined {
  return isTimeUnit(unit) ? value * MINUTES_PER_UNIT[unit] : undefined;
}

function isPurifierSign(registry: Registry, entry: HaRegistryEntry, state: HaState): boolean {
  // SwitchBot names its purifier fans, they report no filter in percent
  if (domainOf(entry) === 'fan') return entry.translation_key === 'air_purifier';
  const part = purifierPart(registry, state);
  return (part !== undefined && PURIFIER_SIGNS.has(part)) || isNamed(entry, 'sensor', FILTER_SIGN_NAMES);
}

function isTimeUnit(unit: string | undefined): unit is string {
  return unit !== undefined && Object.hasOwn(MINUTES_PER_UNIT, unit);
}

function isNamed(entry: HaRegistryEntry, domain: string, names: readonly string[]): boolean {
  const key = entry.translation_key ?? '';
  return domainOf(entry) === domain && names.some((name) => key.includes(name) || entry.entity_id.includes(name));
}

function batteryPart(registry: Registry, state: HaState): string | undefined {
  const entry = registry.byEntityId.get(state.entity_id);
  const entity = entry?.device_id ? batteryEntity(entry, state) : undefined;
  return entity?.kind === 'battery' ? entity.part : undefined;
}

function airQualityPart(registry: Registry, state: HaState): string | undefined {
  const entry = registry.byEntityId.get(state.entity_id);
  if (!entry?.device_id || domainOf(entry) !== 'sensor') return undefined;
  return AIR_QUALITY_CLASSES[state.attributes.device_class ?? ''];
}
