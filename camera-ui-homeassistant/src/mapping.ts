import { fromUnitSystem, SENSOR_META, SensorDomain, SensorType, toUnitSystem, UnitSystem } from '@camera.ui/sdk';

import type { SensorMeta } from '@camera.ui/sdk';
import type { HaState } from './types.js';

const DEVICE_CLASS_ALIASES: Record<string, string> = {
  door: 'opening',
  window: 'opening',
  garage_door: 'opening',
  presence: 'occupancy',
  safety: 'problem',
};

// battery entities come along as the battery of their device
const SKIPPED_DEVICE_CLASSES = new Set(['battery']);

export type EntityMapping =
  | { kind: 'binary'; meta: SensorMeta }
  | { kind: 'measurement'; meta: SensorMeta }
  | { kind: 'presence' }
  | { kind: 'motion' }
  | { kind: 'audio' }
  | { kind: 'doorbell' }
  | { kind: 'button' };

const binaryMetas = new Map<string, SensorMeta>();
const measurementMetas = new Map<string, SensorMeta>();

for (const meta of SENSOR_META as readonly SensorMeta[]) {
  const semantics = meta.semantics;
  if (!semantics?.deviceClass || meta.type === SensorType.Battery) continue;
  if (semantics.domain === SensorDomain.Binary && meta.properties[semantics.stateProperty]?.type === 'boolean') {
    binaryMetas.set(semantics.deviceClass, meta);
  }
  if (semantics.domain === SensorDomain.Measurement && meta.properties[semantics.stateProperty]?.type === 'number') {
    measurementMetas.set(semantics.deviceClass, meta);
  }
}

export function mapEntity(state: HaState): EntityMapping | undefined {
  const domain = state.entity_id.split('.')[0];
  const rawClass = state.attributes.device_class ?? '';
  const deviceClass = DEVICE_CLASS_ALIASES[rawClass] ?? rawClass;

  if (SKIPPED_DEVICE_CLASSES.has(deviceClass)) return undefined;

  if (domain === 'binary_sensor') {
    // motion and sound are detection types without catalog semantics, mapped explicitly
    if (deviceClass === 'motion' || deviceClass === 'moving') return { kind: 'motion' };
    if (deviceClass === 'sound') return { kind: 'audio' };
    const meta = binaryMetas.get(deviceClass);
    return meta ? { kind: 'binary', meta } : undefined;
  }

  if (domain === 'sensor') {
    if (state.attributes.state_class !== 'measurement') return undefined;
    const meta = measurementMetas.get(deviceClass);
    return meta ? { kind: 'measurement', meta } : undefined;
  }

  // a person already bundles its trackers, a router integration makes a device_tracker for every device in the network
  if (domain === 'person') {
    return { kind: 'presence' };
  }

  if (domain === 'event' && deviceClass === 'doorbell') {
    return { kind: 'doorbell' };
  }

  if (domain === 'event' && deviceClass === 'button') {
    return { kind: 'button' };
  }

  return undefined;
}

export function entityUnit(state: HaState): string | undefined {
  const unit = state.attributes.unit_of_measurement;
  return typeof unit === 'string' && unit.length ? unit : undefined;
}

export function entityDisplayName(state: HaState): string {
  const raw = state.attributes.friendly_name;
  const name = typeof raw === 'string' || typeof raw === 'number' ? String(raw).trim() : '';
  return name.length ? name : state.entity_id;
}

export function inStoredUnit(value: number, unit: string | undefined, stored: string | undefined): number {
  // Home Assistant reports in its own unit system, a temperature can arrive in °F
  if (!unit || !stored || unit === stored) return value;
  return toUnitSystem(value, stored, UnitSystem.Imperial).unit === unit ? fromUnitSystem(value, stored, UnitSystem.Imperial) : value;
}

export function fromStoredUnit(value: number, stored: string, unit: string): number {
  const imperial = toUnitSystem(value, stored, UnitSystem.Imperial);
  return imperial.unit === unit ? imperial.value : value;
}
