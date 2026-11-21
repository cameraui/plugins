import { SensorType } from '@camera.ui/sdk';

import { HaBatteryInfo } from './cameraSensors.js';
import { entityDevice } from './devices.js';
import { batteryEntity } from './integrations/generic.js';

import type { DeviceInfo } from '@camera.ui/sdk';
import type { BatteryPart } from './cameraSensors.js';
import type { HaState, Registry } from './types.js';

const NATIVE_ID_PREFIX = 'battery:';

export class DeviceBattery {
  public readonly sensor: HaBatteryInfo;

  private entities = new Map<string, BatteryPart>();

  constructor(
    public readonly nativeId: string,
    public readonly deviceId: string,
    name: string,
  ) {
    this.sensor = new HaBatteryInfo(nativeId, new Set(), name);
    this.sensor.setSourceState('unavailable');
  }

  public get entityIds(): string[] {
    return [...this.entities.keys()];
  }

  public get levelEntityId(): string | undefined {
    return levelEntity(this.entities);
  }

  public follow(entities: Map<string, BatteryPart>): void {
    this.entities = entities;
    this.sensor.follow(new Set(entities.values()));
    const level = this.levelEntityId;
    if (level) this.sensor.setAddress(level);
  }

  public apply(entityId: string, state: HaState | undefined): void {
    const part = this.entities.get(entityId);
    if (!part) return;
    const known = state !== undefined && state.state !== 'unavailable' && state.state !== 'unknown';
    if (part === 'level') this.sensor.setSourceState(known ? 'connected' : 'unavailable');
    if (known) this.sensor.apply(part, state.state);
  }
}

export function deviceBatteryId(deviceId: string): string {
  return `${NATIVE_ID_PREFIX}${deviceId}`;
}

export function batteryDeviceId(nativeId: string): string | undefined {
  return nativeId.startsWith(NATIVE_ID_PREFIX) ? nativeId.slice(NATIVE_ID_PREFIX.length) : undefined;
}

export function isBatteryState(registry: Registry | undefined, state: HaState): boolean {
  return registry !== undefined && batteryPart(registry, state) !== undefined;
}

export function batteryEntities(registry: Registry, states: Iterable<HaState>, deviceId: string): Map<string, BatteryPart> {
  const entities = new Map<string, BatteryPart>();
  for (const state of states) {
    const part = registry.byEntityId.get(state.entity_id)?.device_id === deviceId ? batteryPart(registry, state) : undefined;
    // one entity per part, a second level sensor of the same device stays out
    if (part && ![...entities.values()].includes(part)) entities.set(state.entity_id, part);
  }
  return entities;
}

export function batteryDevice(registry: Registry, entities: Map<string, BatteryPart>): DeviceInfo | undefined {
  const level = levelEntity(entities);
  return entityDevice(registry, level ? registry.byEntityId.get(level) : undefined, SensorType.Battery)?.device;
}

export function levelEntity(entities: Map<string, BatteryPart>): string | undefined {
  return [...entities].find(([, part]) => part === 'level')?.[0];
}

function batteryPart(registry: Registry, state: HaState): BatteryPart | undefined {
  const entry = registry.byEntityId.get(state.entity_id);
  const entity = entry?.device_id ? batteryEntity(entry, state) : undefined;
  return entity?.kind === 'battery' ? entity.part : undefined;
}
