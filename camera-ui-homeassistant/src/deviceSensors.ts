import { AirQualityProperty, SensorType } from '@camera.ui/sdk';

import { HaAirQualityInfo, HaBatteryInfo } from './cameraSensors.js';
import { entityDevice } from './devices.js';
import { batteryEntity } from './integrations/generic.js';
import { domainOf } from './integrations/helpers.js';

import type { AirQualityReading, DeviceInfo, Sensor } from '@camera.ui/sdk';
import type { HaState, Registry } from './types.js';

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

const AIR_QUALITY_CLASSES: Record<string, AirQualityReading> = {
  aqi: AirQualityProperty.Aqi,
  pm25: AirQualityProperty.Pm25,
  pm10: AirQualityProperty.Pm10,
  volatile_organic_compounds: AirQualityProperty.Voc,
  nitrogen_dioxide: AirQualityProperty.No2,
};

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
    const unit = state.attributes.unit_of_measurement;
    this.sensor.apply(part, state.state, typeof unit === 'string' ? unit : undefined);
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

export function isDeviceSensorState(registry: Registry | undefined, state: HaState): boolean {
  return registry !== undefined && DEVICE_SENSOR_KINDS.some((kind) => kind.partOf(registry, state) !== undefined);
}

export function partDevices(kind: DeviceSensorKind, registry: Registry, states: Iterable<HaState>): Set<string> {
  const deviceIds = new Set<string>();
  for (const state of states) {
    const deviceId = kind.partOf(registry, state) ? registry.byEntityId.get(state.entity_id)?.device_id : undefined;
    if (deviceId) deviceIds.add(deviceId);
  }
  return deviceIds;
}

export function deviceSensorEntities(kind: DeviceSensorKind, registry: Registry, states: Iterable<HaState>, deviceId: string): Map<string, string> {
  const entities = new Map<string, string>();
  for (const state of states) {
    const part = registry.byEntityId.get(state.entity_id)?.device_id === deviceId ? kind.partOf(registry, state) : undefined;
    // one entity per part, a second one for the same reading stays out
    if (part && ![...entities.values()].includes(part)) entities.set(state.entity_id, part);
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
