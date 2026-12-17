import { SensorType } from '@camera.ui/sdk';

import { isCameraRecord } from './account.js';
import {
  EufyBatteryInfo,
  EufyColdSensor,
  EufyContactSensor,
  EufyLeakSensor,
  EufyLightControl,
  EufyLockControl,
  EufyMotionSensor,
  EufySecuritySystem,
  EufySirenControl,
  EufySmokeSensor,
  EufyTamperSensor,
  EufyVacuumControl,
  smartLight,
} from './sensors.js';
import { batteryLevel } from './utils.js';

import type { AdoptedSensor, DeviceInfo, DiscoveredSensor, LoggerService, SensorOptions } from '@camera.ui/sdk';
import type { AnyDeviceEvent, Device, EufyDevice } from '@mega-yfue/eufy-sdk';
import type { GuardModeWriter } from './sensors.js';

const KINDS = {
  contact: { type: SensorType.Contact, label: 'Contact' },
  motion: { type: SensorType.Motion, label: 'Motion' },
  lock: { type: SensorType.Lock, label: 'Lock' },
  securitySystem: { type: SensorType.SecuritySystem, label: 'Guard Mode' },
  siren: { type: SensorType.Siren, label: 'Siren' },
  leak: { type: SensorType.Leak, label: 'Leak' },
  smoke: { type: SensorType.Smoke, label: 'Smoke' },
  cold: { type: SensorType.Cold, label: 'Freeze' },
  tamper: { type: SensorType.Tamper, label: 'Tamper' },
  vacuum: { type: SensorType.Vacuum, label: 'Vacuum' },
  light: { type: SensorType.Light, label: 'Light' },
  battery: { type: SensorType.Battery, label: 'Battery' },
} as const;

type StandaloneKind = keyof typeof KINDS;

const PRIMARY_KINDS: StandaloneKind[] = ['lock', 'securitySystem', 'vacuum', 'light', 'contact', 'motion', 'smoke', 'leak', 'siren'];

type BindableStandalone =
  | EufyContactSensor
  | EufyLockControl
  | EufySecuritySystem
  | EufySirenControl
  | EufyLeakSensor
  | EufySmokeSensor
  | EufyColdSensor
  | EufyTamperSensor
  | EufyVacuumControl
  | EufyLightControl
  | EufyBatteryInfo;

export type StandaloneSensorInstance = EufyMotionSensor | BindableStandalone;

export class StandaloneSensor {
  constructor(
    public readonly nativeId: string,
    public readonly sn: string,
    public readonly kind: StandaloneKind,
    public readonly sensor: StandaloneSensorInstance,
  ) {}

  public join(record: EufyDevice, device: Device): void {
    this.sensor.setDeviceInfo(deviceInfo(record, device), { primary: mainKind(standaloneKinds(record, device)) === this.kind });
  }

  public bind(device: Device | undefined): void {
    if (!(this.sensor instanceof EufyMotionSensor)) this.sensor.device = device;
    this.sensor.setSourceState(device ? 'connected' : 'unavailable');
    if (!device) return;
    this.sync();
    if (this.sensor instanceof EufyLockControl) this.sensor.refresh();
  }

  public markRemoved(): void {
    if (!(this.sensor instanceof EufyMotionSensor)) this.sensor.device = undefined;
    this.sensor.setSourceState('removed');
  }

  public handleEvent(event: AnyDeviceEvent, direct: boolean): void {
    // events of a device behind a station also name the station, only its guard mode and alarm concern it
    if (!direct && event.eventName !== 'alarm' && event.eventName !== 'armingModeChanged') return;

    if (this.sensor instanceof EufyMotionSensor) {
      if (event.eventName === 'motion') this.sensor.pulse();
      return;
    }
    if (event.eventName === 'alarm') {
      if (this.sensor instanceof EufySecuritySystem) this.sensor.handleAlarm(event);
      return;
    }
    if (event.eventName === 'batteryAlert') {
      if (event.state === 'low' && this.sensor instanceof EufyBatteryInfo) this.sensor.reportLow();
      return;
    }
    if (event.eventName === 'contactState' && event.open !== undefined && this.sensor instanceof EufyContactSensor) {
      this.sensor.setDetected(event.open);
      return;
    }
    if (event.eventName === 'propertyChanged' || event.eventName === 'armingModeChanged' || event.eventName === 'lockState' || event.eventName === 'contactState') {
      this.sync();
    }
  }

  private sync(): void {
    if (!(this.sensor instanceof EufyMotionSensor)) this.sensor.sync();
  }
}

export function discoverStandaloneSensors(record: EufyDevice, device: Device): DiscoveredSensor[] {
  const kinds = standaloneKinds(record, device);
  const main = mainKind(kinds);
  const info = deviceInfo(record, device);
  return kinds.map((kind) => ({
    id: standaloneNativeId(record.sn, kind),
    name: KINDS[kind].label,
    type: KINDS[kind].type,
    address: record.sn,
    device: info,
    primary: kind === main,
  }));
}

export function createStandaloneSensor(record: AdoptedSensor, logger: LoggerService, writeGuardMode: GuardModeWriter): StandaloneSensor | undefined {
  const parsed = parseNativeId(record.nativeId);
  if (!parsed) return undefined;

  const options: SensorOptions = { nativeId: record.nativeId, address: parsed.sn, capabilities: record.capabilities, propertySpecs: record.propertySpecs };
  const sensor = buildSensor(parsed.kind, record.name, options, logger, writeGuardMode);
  sensor.setSourceState('unavailable');
  return new StandaloneSensor(record.nativeId, parsed.sn, parsed.kind, sensor);
}

function deviceInfo(record: EufyDevice, device: Device): DeviceInfo {
  return { id: record.sn, name: device.name, manufacturer: 'Eufy', model: device.modelName, serialNumber: record.sn };
}

function mainKind(kinds: StandaloneKind[]): StandaloneKind | undefined {
  return PRIMARY_KINDS.find((kind) => kinds.includes(kind));
}

function standaloneKinds(record: EufyDevice, device: Device): StandaloneKind[] {
  if (isCameraRecord(record)) return [];

  // sdk model hints also match the name the user gave, a name alone must not create a sensor
  const kinds: StandaloneKind[] = [];
  if (device.contact?.()) kinds.push('contact');
  if (device.has('motion') && record.deviceClass === 'sensor' && !device.contact?.()) kinds.push('motion');
  if (device.lock?.() && record.deviceClass === 'other') kinds.push('lock');
  if (device.arming?.()) kinds.push('securitySystem');
  if (device.siren?.()?.trigger) kinds.push('siren');
  if (device.leak?.()?.leakDetected !== undefined) kinds.push('leak');
  if (device.smoke?.()?.smokeDetected !== undefined) kinds.push('smoke');
  if (device.leak?.()?.lowTemperature !== undefined) kinds.push('cold');
  if (device.contact?.()?.tampered !== undefined) kinds.push('tamper');
  // older robovacs run on the tuya cloud, the sdk reads them but sends them no command
  if (device.vacuumClean?.()?.startCleaning) kinds.push('vacuum');
  if (device.smartLight?.()?.on) kinds.push('light');
  if (kinds.length && batteryLevel(device) !== undefined) kinds.push('battery');
  return kinds;
}

function buildSensor(kind: StandaloneKind, name: string, options: SensorOptions, logger: LoggerService, writeGuardMode: GuardModeWriter): StandaloneSensorInstance {
  switch (kind) {
    case 'contact':
      return new EufyContactSensor(undefined, name, options);
    case 'motion':
      return new EufyMotionSensor(name, options);
    case 'lock':
      return new EufyLockControl(undefined, logger, name, options);
    case 'securitySystem':
      return new EufySecuritySystem(undefined, logger, writeGuardMode, name, options);
    case 'siren':
      return new EufySirenControl(undefined, logger, name, options);
    case 'leak':
      return new EufyLeakSensor(undefined, name, options);
    case 'smoke':
      return new EufySmokeSensor(undefined, name, options);
    case 'cold':
      return new EufyColdSensor(undefined, name, options);
    case 'tamper':
      return new EufyTamperSensor(undefined, name, options);
    case 'vacuum':
      return new EufyVacuumControl(undefined, logger, name, options);
    case 'light':
      return new EufyLightControl(undefined, logger, smartLight, name, options);
    case 'battery':
      return new EufyBatteryInfo(undefined, name, options);
  }
}

function standaloneNativeId(sn: string, kind: StandaloneKind): string {
  return `${sn}:${kind}`;
}

function parseNativeId(nativeId: string): { sn: string; kind: StandaloneKind } | undefined {
  const separator = nativeId.lastIndexOf(':');
  if (separator <= 0) return undefined;
  const kind = nativeId.slice(separator + 1);
  if (!(kind in KINDS)) return undefined;
  return { sn: nativeId.slice(0, separator), kind: kind as StandaloneKind };
}
