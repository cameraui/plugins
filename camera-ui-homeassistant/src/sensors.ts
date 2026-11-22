import { ButtonPress, ButtonProperty, ButtonTrigger, DoorbellTrigger, MotionSensor, PresenceSensor, Sensor, SensorType, sensorMeta } from '@camera.ui/sdk';

import { HaAudioSensor, HaObjectSensor } from './cameraSensors.js';
import { applyControlState, controlKindForEntity, createControl } from './controls.js';
import { entityUnit, inStoredUnit, mapEntity } from './mapping.js';
import { importOptions } from './types.js';

import type { SensorCategory, SensorMeta } from '@camera.ui/sdk';
import type { CommandFn, ControlKind, HaControl } from './controls.js';
import type { Detection } from './integrations/types.js';
import type { HaState } from './types.js';

export class ImportedStateSensor extends Sensor<Record<string, unknown>> {
  readonly type: SensorType;
  readonly category: SensorCategory;
  readonly unit: string | undefined;

  private readonly stateProperty: string;

  constructor(meta: SensorMeta, name: string, nativeId: string) {
    super(name, importOptions(nativeId));
    this.type = meta.type;
    this.category = meta.category;
    this.stateProperty = meta.semantics!.stateProperty;
    this.unit = meta.properties[this.stateProperty]?.unit;

    const initial = meta.virtual?.properties?.[this.stateProperty] ?? (meta.properties[this.stateProperty]?.type === 'number' ? 0 : false);
    this._writeState({ [this.stateProperty]: initial });
  }

  writeStateValue(value: boolean | number): void {
    this._writeState({ [this.stateProperty]: value });
  }

  updateValue(): void {}
}

export type ImportedSensor =
  | { kind: 'binary' | 'measurement'; sensor: ImportedStateSensor }
  | { kind: 'presence'; sensor: PresenceSensor }
  | { kind: 'motion'; sensor: MotionSensor }
  | { kind: 'object'; sensor: HaObjectSensor }
  | { kind: 'audio'; sensor: HaAudioSensor }
  | { kind: 'doorbell'; sensor: DoorbellTrigger; lastEventState?: string }
  | { kind: 'button'; sensor: ButtonTrigger; lastEventState?: string }
  | { kind: 'control'; controlKind: ControlKind; sensor: HaControl };

export interface ImportSpec {
  type: SensorType;
  name: string;
  nativeId: string;
  address?: string;
}

const CONTROL_SENSOR_TYPES: Record<ControlKind, SensorType> = {
  lock: SensorType.Lock,
  garage: SensorType.Garage,
  cover: SensorType.Cover,
  thermostat: SensorType.Thermostat,
  fan: SensorType.Fan,
  valve: SensorType.Valve,
  scene: SensorType.Scene,
  humidifier: SensorType.Humidifier,
  airPurifier: SensorType.AirPurifier,
  waterHeater: SensorType.WaterHeater,
  vacuum: SensorType.Vacuum,
  lawnMower: SensorType.LawnMower,
  mediaPlayer: SensorType.MediaPlayer,
  securitySystem: SensorType.SecuritySystem,
  switch: SensorType.Switch,
  outlet: SensorType.Outlet,
  light: SensorType.Light,
  siren: SensorType.Siren,
};

const CONTROL_KINDS = new Map(Object.entries(CONTROL_SENSOR_TYPES).map(([kind, type]) => [type, kind as ControlKind]));
const DETECTION_SENSOR_TYPES: Record<Detection['kind'], SensorType> = {
  motion: SensorType.Motion,
  object: SensorType.Object,
  audio: SensorType.Audio,
  doorbell: SensorType.Doorbell,
};

// a standalone sensor follows one entity, a fixed key keeps a rename from leaving a detection behind
const ENTITY_KEY = 'entity';

// one-shot events only, the start of a hold (initial_press, long_press, repeat) is no press of its own
const HA_PRESSES: Record<string, ButtonPress> = {
  short_release: ButtonPress.Single,
  multi_press_1: ButtonPress.Single,
  single: ButtonPress.Single,
  single_push: ButtonPress.Single,
  double_short_release: ButtonPress.Double,
  multi_press_2: ButtonPress.Double,
  double: ButtonPress.Double,
  double_push: ButtonPress.Double,
  long_release: ButtonPress.Long,
  long: ButtonPress.Long,
  long_push: ButtonPress.Long,
};
const PRESS_ORDER = [ButtonPress.Single, ButtonPress.Double, ButtonPress.Long];

export function importableSensorType(state: HaState, doorbells: ReadonlySet<string>): SensorType | undefined {
  if (isBinarySensor(state) && doorbells.has(state.entity_id)) return SensorType.Doorbell;
  const controlKind = controlKindForEntity(state);
  if (controlKind) return CONTROL_SENSOR_TYPES[controlKind];
  const mapping = mapEntity(state);
  if (!mapping) return undefined;
  if (mapping.kind === 'motion') return SensorType.Motion;
  if (mapping.kind === 'audio') return SensorType.Audio;
  if (mapping.kind === 'doorbell') return SensorType.Doorbell;
  if (mapping.kind === 'button') return SensorType.Button;
  if (mapping.kind === 'presence') return SensorType.Presence;
  return mapping.meta.type;
}

export function detectionSensorType(detection: Detection): SensorType {
  return DETECTION_SENSOR_TYPES[detection.kind];
}

export function createImportedSensor(spec: ImportSpec, commandFor: (kind: ControlKind) => CommandFn): ImportedSensor | undefined {
  const imported = buildImportedSensor(spec, commandFor);
  if (imported && spec.address) imported.sensor.setAddress(spec.address);
  return imported;
}

function buildImportedSensor({ type, name, nativeId }: ImportSpec, commandFor: (kind: ControlKind) => CommandFn): ImportedSensor | undefined {
  const controlKind = CONTROL_KINDS.get(type);
  if (controlKind) {
    return { kind: 'control', controlKind, sensor: createControl(controlKind, name, nativeId, commandFor(controlKind)) };
  }
  if (type === SensorType.Motion) {
    return { kind: 'motion', sensor: new MotionSensor(name, importOptions(nativeId)) };
  }
  if (type === SensorType.Object) {
    return { kind: 'object', sensor: new HaObjectSensor(nativeId, name) };
  }
  if (type === SensorType.Audio) {
    return { kind: 'audio', sensor: new HaAudioSensor(nativeId, name) };
  }
  if (type === SensorType.Doorbell) {
    return { kind: 'doorbell', sensor: new DoorbellTrigger(name, importOptions(nativeId)) };
  }
  if (type === SensorType.Button) {
    // which presses the entity offers is only known from its state
    return { kind: 'button', sensor: new ButtonTrigger(name, { ...importOptions(nativeId), presses: [ButtonPress.Double, ButtonPress.Long] }) };
  }
  if (type === SensorType.Presence) {
    return { kind: 'presence', sensor: new PresenceSensor(name, importOptions(nativeId)) };
  }

  const meta = sensorMeta(type);
  const stateProperty = meta?.semantics?.stateProperty;
  if (!meta || !stateProperty) return undefined;
  const kind = meta.properties[stateProperty]?.type === 'number' ? 'measurement' : 'binary';
  return { kind, sensor: new ImportedStateSensor(meta, name, nativeId) };
}

export function entityUnavailable(imported: ImportedSensor, state: HaState): boolean {
  if (state.state === 'unavailable') return true;
  // an event's or scene's state is the time it last fired, unknown before the first time
  const timestamped = imported.kind === 'doorbell' || imported.kind === 'button' || (imported.kind === 'control' && imported.controlKind === 'scene');
  return state.state === 'unknown' && !timestamped && !isWaterHeater(imported);
}

function isWaterHeater(imported: ImportedSensor): boolean {
  // a water heater's state is its operation, unknown when it has none
  return imported.kind === 'control' && imported.controlKind === 'waterHeater';
}

export function applyEntityState(imported: ImportedSensor, state: HaState, live: boolean, detection: Detection | undefined): void {
  if (imported.kind === 'doorbell') {
    if (isBinarySensor(state)) {
      const pressed = live && imported.lastEventState === 'off' && state.state === 'on';
      imported.lastEventState = state.state;
      if (pressed) imported.sensor.trigger();
      return;
    }
    if (state.state === 'unavailable') return;
    if (eventFired(imported, state, live)) imported.sensor.trigger();
    return;
  }

  if (imported.kind === 'button') {
    imported.sensor.setPropertySpec(ButtonProperty.Press, { values: offeredPresses(state) });
    const press = HA_PRESSES[String(state.attributes.event_type)];
    if (eventFired(imported, state, live) && press) imported.sensor.press(press);
    return;
  }

  if (state.state === 'unavailable' || (state.state === 'unknown' && !isWaterHeater(imported))) return;

  if (imported.kind === 'control') {
    applyControlState(imported.controlKind, imported.sensor, state, live);
    return;
  }

  if (imported.kind === 'motion') {
    imported.sensor.reportDetections(state.state === 'on');
    return;
  }

  if (imported.kind === 'audio') {
    imported.sensor.set(ENTITY_KEY, detection?.kind === 'audio' ? detection.sound : '', state.state === 'on');
    return;
  }

  if (imported.kind === 'object') {
    if (detection?.kind === 'object') imported.sensor.set(ENTITY_KEY, detection.label, state.state === 'on');
    return;
  }

  if (imported.kind === 'binary') {
    imported.sensor.writeStateValue(state.state === 'on');
    return;
  }

  if (imported.kind === 'presence') {
    const home = state.state === 'home';
    imported.sensor.setDetected(home);
    // away from home the state is the zone's name, or not_home outside every zone
    imported.sensor.setZone(home || state.state === 'not_home' ? '' : state.state);
    return;
  }

  const value = Number(state.state);
  if (Number.isNaN(value)) return;
  imported.sensor.writeStateValue(inStoredUnit(value, entityUnit(state), imported.sensor.unit));
}

function eventFired(imported: { lastEventState?: string }, state: HaState, live: boolean): boolean {
  // an event entity's state is its last trigger time, only a live change is a new event
  const changed = imported.lastEventState !== undefined && imported.lastEventState !== state.state;
  imported.lastEventState = state.state;
  return live && changed && state.state !== 'unknown';
}

function offeredPresses(state: HaState): ButtonPress[] {
  const types = Array.isArray(state.attributes.event_types) ? state.attributes.event_types : [];
  const offered = new Set([ButtonPress.Single, ...types.flatMap((type) => HA_PRESSES[String(type)] ?? [])]);
  return PRESS_ORDER.filter((press) => offered.has(press));
}

function isBinarySensor(state: HaState): boolean {
  return state.entity_id.startsWith('binary_sensor.');
}
