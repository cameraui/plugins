import {
  GarageControl,
  GarageProperty,
  GarageState,
  LightCapability,
  LightColorMode,
  LightControl,
  LightProperty,
  LockControl,
  LockProperty,
  LockState,
  OutletControl,
  OutletProperty,
  SecuritySystem,
  SecuritySystemProperty,
  SecuritySystemState,
  SirenControl,
  SirenProperty,
  SensorType,
  sensorMeta,
  SwitchControl,
  SwitchProperty,
} from '@camera.ui/sdk';

import { importOptions } from './types.js';

import type { LightColor } from '@camera.ui/sdk';
import type { HaState, HaStateAttributes } from './types.js';

export type ControlKind = 'lock' | 'garage' | 'securitySystem' | 'switch' | 'outlet' | 'light' | 'siren';

export type CommandFn = (property: string, value: unknown) => Promise<void>;

const ARM_FEATURES: [number, SecuritySystemState][] = [
  [1, SecuritySystemState.StayArm],
  [2, SecuritySystemState.AwayArm],
  [4, SecuritySystemState.NightArm],
];

const HA_COLOR_MODES = new Set(['hs', 'xy', 'rgb', 'rgbw', 'rgbww']);

const KELVIN = sensorMeta(SensorType.Light)?.properties[LightProperty.ColorTemperature];

export interface ServiceCall {
  domain: string;
  service: string;
  data?: Record<string, unknown>;
}

export class HaLockControl extends LockControl {
  constructor(
    name: string,
    nativeId: string,
    private readonly command: CommandFn,
  ) {
    super(name, importOptions(nativeId));
  }

  writeStates(partial: Record<string, unknown>): void {
    this._writeState(partial);
  }

  override async updateValue(property: string, value: unknown): Promise<void> {
    this._writeState({ [property]: value });
    await this.command(property, value);
  }
}

export class HaGarageControl extends GarageControl {
  constructor(
    name: string,
    nativeId: string,
    private readonly command: CommandFn,
  ) {
    super(name, importOptions(nativeId));
  }

  writeStates(partial: Record<string, unknown>): void {
    this._writeState(partial);
  }

  override async updateValue(property: string, value: unknown): Promise<void> {
    this._writeState({ [property]: value });
    await this.command(property, value);
  }
}

export class HaSecuritySystem extends SecuritySystem {
  constructor(
    name: string,
    nativeId: string,
    private readonly command: CommandFn,
  ) {
    super(name, importOptions(nativeId));
  }

  writeStates(partial: Record<string, unknown>): void {
    this._writeState(partial);
  }

  offerModes(supportedFeatures: number): void {
    const armable = ARM_FEATURES.filter(([bit]) => supportedFeatures & bit).map(([, state]) => state);
    this.setPropertySpec(SecuritySystemProperty.TargetState, { values: [...armable, SecuritySystemState.Disarmed] });
  }

  override async updateValue(property: string, value: unknown): Promise<void> {
    this._writeState({ [property]: value });
    await this.command(property, value);
  }
}

export class HaSwitchControl extends SwitchControl {
  constructor(
    name: string,
    nativeId: string,
    private readonly command: CommandFn,
  ) {
    super(name, importOptions(nativeId));
  }

  writeStates(partial: Record<string, unknown>): void {
    this._writeState(partial);
  }

  override async updateValue(property: string, value: unknown): Promise<void> {
    this._writeState({ [property]: value });
    await this.command(property, value);
  }
}

export class HaOutletControl extends OutletControl {
  constructor(
    name: string,
    nativeId: string,
    private readonly command: CommandFn,
  ) {
    super(name, importOptions(nativeId));
  }

  writeStates(partial: Record<string, unknown>): void {
    this._writeState(partial);
  }

  override async updateValue(property: string, value: unknown): Promise<void> {
    this._writeState({ [property]: value });
    await this.command(property, value);
  }
}

export class HaLightControl extends LightControl {
  constructor(
    name: string,
    nativeId: string,
    private readonly command: CommandFn,
  ) {
    super(name, importOptions(nativeId));
  }

  writeStates(partial: Record<string, unknown>): void {
    this._writeState(partial);
  }

  offerColorModes({ supported_color_modes: modes, min_color_temp_kelvin: min, max_color_temp_kelvin: max }: HaStateAttributes): void {
    if (!Array.isArray(modes)) return;
    const capabilities: LightCapability[] = [];
    if (modes.some((mode) => mode !== 'onoff')) capabilities.push(LightCapability.Brightness);
    if (modes.includes('color_temp')) capabilities.push(LightCapability.ColorTemperature);
    if (modes.some((mode) => HA_COLOR_MODES.has(mode as string))) capabilities.push(LightCapability.Color);
    if (capabilities.join() !== this.capabilities.join()) this.capabilities = capabilities;

    if (typeof min === 'number' && typeof max === 'number') {
      this.setPropertySpec(LightProperty.ColorTemperature, {
        min: Math.max(Math.round(min), KELVIN?.min ?? 0),
        max: Math.min(Math.round(max), KELVIN?.max ?? Infinity),
      });
    }
  }

  override async updateValue(property: string, value: unknown): Promise<void> {
    // the setters switch the color mode, Home Assistant reports the real one afterwards
    await super.updateValue(property, value);
    await this.command(property, value);
  }
}

export class HaSirenControl extends SirenControl {
  constructor(
    name: string,
    nativeId: string,
    private readonly command: CommandFn,
  ) {
    super(name, importOptions(nativeId));
  }

  writeStates(partial: Record<string, unknown>): void {
    this._writeState(partial);
  }

  override async updateValue(property: string, value: unknown): Promise<void> {
    this._writeState({ [property]: value });
    await this.command(property, value);
  }
}

export type HaControl = HaLockControl | HaGarageControl | HaSecuritySystem | HaSwitchControl | HaOutletControl | HaLightControl | HaSirenControl;

export function controlKindForEntity(state: HaState): ControlKind | undefined {
  const domain = state.entity_id.split('.')[0];
  const deviceClass = state.attributes.device_class ?? '';

  if (domain === 'lock') return 'lock';
  if (domain === 'cover' && ['garage', 'garage_door', 'gate'].includes(deviceClass)) return 'garage';
  if (domain === 'alarm_control_panel') return 'securitySystem';
  if (domain === 'switch' && deviceClass === 'outlet') return 'outlet';
  if (domain === 'switch' || domain === 'input_boolean') return 'switch';
  if (domain === 'light') return 'light';
  if (domain === 'siren') return 'siren';
  return undefined;
}

export function applyControlState(kind: ControlKind, control: HaControl, state: HaState): void {
  switch (kind) {
    case 'lock': {
      const locked = state.state === 'locked' || state.state === 'locking';
      const current = state.state === 'jammed' ? LockState.Unknown : locked ? LockState.Secured : LockState.Unsecured;
      control.writeStates({ [LockProperty.CurrentState]: current, [LockProperty.TargetState]: current === LockState.Unknown ? LockState.Unsecured : current });
      break;
    }
    case 'garage': {
      const current =
        state.state === 'open'
          ? GarageState.Open
          : state.state === 'opening'
            ? GarageState.Opening
            : state.state === 'closing'
              ? GarageState.Closing
              : GarageState.Closed;
      const target = current === GarageState.Open || current === GarageState.Opening ? GarageState.Open : GarageState.Closed;
      control.writeStates({ [GarageProperty.CurrentState]: current, [GarageProperty.TargetState]: target });
      break;
    }
    case 'securitySystem': {
      const map: Record<string, SecuritySystemState> = {
        armed_home: SecuritySystemState.StayArm,
        armed_away: SecuritySystemState.AwayArm,
        armed_night: SecuritySystemState.NightArm,
        armed_vacation: SecuritySystemState.AwayArm,
        disarmed: SecuritySystemState.Disarmed,
        triggered: SecuritySystemState.AlarmTriggered,
      };
      if (control instanceof HaSecuritySystem && state.attributes.supported_features !== undefined) control.offerModes(state.attributes.supported_features);
      const current = map[state.state];
      if (current === undefined) return;
      const target = current === SecuritySystemState.AlarmTriggered ? SecuritySystemState.Disarmed : current;
      control.writeStates({ [SecuritySystemProperty.CurrentState]: current, [SecuritySystemProperty.TargetState]: target });
      break;
    }
    case 'switch': {
      control.writeStates({ [SwitchProperty.On]: state.state === 'on' });
      break;
    }
    case 'outlet': {
      control.writeStates({ [OutletProperty.On]: state.state === 'on' });
      break;
    }
    case 'light': {
      if (control instanceof HaLightControl) control.offerColorModes(state.attributes);
      control.writeStates(lightState(state));
      break;
    }
    case 'siren': {
      control.writeStates({ [SirenProperty.Active]: state.state === 'on' });
      break;
    }
  }
}

const LOCK_TARGET: string = LockProperty.TargetState;
const GARAGE_TARGET: string = GarageProperty.TargetState;
const SECURITY_TARGET: string = SecuritySystemProperty.TargetState;
const SWITCH_ON: string = SwitchProperty.On;
const OUTLET_ON: string = OutletProperty.On;
const LIGHT_ON: string = LightProperty.On;
const LIGHT_BRIGHTNESS: string = LightProperty.Brightness;
const LIGHT_COLOR_TEMPERATURE: string = LightProperty.ColorTemperature;
const LIGHT_COLOR: string = LightProperty.Color;
const SIREN_ACTIVE: string = SirenProperty.Active;

export function commandToService(kind: ControlKind, entityId: string, property: string, value: unknown): ServiceCall | undefined {
  const data = { entity_id: entityId };

  switch (kind) {
    case 'lock':
      if (property !== LOCK_TARGET) return undefined;
      return { domain: 'lock', service: value === LockState.Secured ? 'lock' : 'unlock', data };
    case 'garage':
      if (property !== GARAGE_TARGET) return undefined;
      return { domain: 'cover', service: value === GarageState.Open ? 'open_cover' : 'close_cover', data };
    case 'securitySystem': {
      if (property !== SECURITY_TARGET) return undefined;
      const services: Record<number, string> = {
        [SecuritySystemState.StayArm]: 'alarm_arm_home',
        [SecuritySystemState.AwayArm]: 'alarm_arm_away',
        [SecuritySystemState.NightArm]: 'alarm_arm_night',
        [SecuritySystemState.Disarmed]: 'alarm_disarm',
      };
      const service = services[value as number];
      return service ? { domain: 'alarm_control_panel', service, data } : undefined;
    }
    case 'switch':
      if (property !== SWITCH_ON) return undefined;
      // homeassistant.turn_on covers switch and input_boolean alike
      return { domain: 'homeassistant', service: value ? 'turn_on' : 'turn_off', data };
    case 'outlet':
      if (property !== OUTLET_ON) return undefined;
      return { domain: 'switch', service: value ? 'turn_on' : 'turn_off', data };
    case 'light':
      if (property === LIGHT_BRIGHTNESS) {
        return { domain: 'light', service: 'turn_on', data: { ...data, brightness_pct: value } };
      }
      if (property === LIGHT_COLOR_TEMPERATURE) {
        return { domain: 'light', service: 'turn_on', data: { ...data, color_temp_kelvin: value } };
      }
      if (property === LIGHT_COLOR) {
        const { hue, saturation } = value as LightColor;
        return { domain: 'light', service: 'turn_on', data: { ...data, hs_color: [hue, saturation] } };
      }
      if (property === LIGHT_ON) {
        return { domain: 'light', service: value ? 'turn_on' : 'turn_off', data };
      }
      return undefined;
    case 'siren':
      if (property !== SIREN_ACTIVE) return undefined;
      return { domain: 'siren', service: value ? 'turn_on' : 'turn_off', data };
  }
}

export function createControl(kind: ControlKind, name: string, nativeId: string, command: CommandFn): HaControl {
  switch (kind) {
    case 'lock':
      return new HaLockControl(name, nativeId, command);
    case 'garage':
      return new HaGarageControl(name, nativeId, command);
    case 'securitySystem':
      return new HaSecuritySystem(name, nativeId, command);
    case 'switch':
      return new HaSwitchControl(name, nativeId, command);
    case 'outlet':
      return new HaOutletControl(name, nativeId, command);
    case 'light':
      return new HaLightControl(name, nativeId, command);
    case 'siren':
      return new HaSirenControl(name, nativeId, command);
  }
}

function lightState({ state, attributes }: HaState): Record<string, unknown> {
  const { brightness, color_mode: mode, color_temp_kelvin: kelvin, hs_color: hs } = attributes;
  const partial: Record<string, unknown> = { [LightProperty.On]: state === 'on' };
  if (typeof brightness === 'number') partial[LightProperty.Brightness] = Math.round((brightness / 255) * 100);
  if (typeof kelvin === 'number') partial[LightProperty.ColorTemperature] = Math.round(kelvin);
  if (Array.isArray(hs) && typeof hs[0] === 'number' && typeof hs[1] === 'number') partial[LightProperty.Color] = { hue: hs[0], saturation: hs[1] };
  if (mode === 'color_temp') partial[LightProperty.ColorMode] = LightColorMode.Temperature;
  else if (HA_COLOR_MODES.has(mode as string)) partial[LightProperty.ColorMode] = LightColorMode.Color;
  return partial;
}
