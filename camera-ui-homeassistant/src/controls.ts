import {
  CoverCapability,
  CoverControl,
  CoverKind,
  CoverProperty,
  CoverState,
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
  ThermostatAction,
  ThermostatCapability,
  ThermostatControl,
  ThermostatMode,
  ThermostatProperty,
} from '@camera.ui/sdk';

import { fromStoredUnit, inStoredUnit } from './mapping.js';
import { importOptions } from './types.js';

import type { LightColor } from '@camera.ui/sdk';
import type { HaState, HaStateAttributes } from './types.js';

export type ControlKind = 'lock' | 'garage' | 'cover' | 'thermostat' | 'securitySystem' | 'switch' | 'outlet' | 'light' | 'siren';

export type CommandFn = (property: string, value: unknown) => Promise<void>;

const ARM_FEATURES: [number, SecuritySystemState][] = [
  [1, SecuritySystemState.StayArm],
  [2, SecuritySystemState.AwayArm],
  [4, SecuritySystemState.NightArm],
];

const HA_COLOR_MODES = new Set(['hs', 'xy', 'rgb', 'rgbw', 'rgbww']);

// CoverEntityFeature and ClimateEntityFeature bits of Home Assistant
const COVER_FEATURES: [number, CoverCapability][] = [
  [4, CoverCapability.Position],
  [8, CoverCapability.Stop],
  [128, CoverCapability.Tilt],
];

const CLIMATE_FEATURES: [number, ThermostatCapability][] = [
  [2, ThermostatCapability.Range],
  [8, ThermostatCapability.FanMode],
  [16, ThermostatCapability.Preset],
];

const HA_COVER_STATES: Record<string, CoverState> = {
  open: CoverState.Open,
  opening: CoverState.Opening,
  closing: CoverState.Closing,
  closed: CoverState.Closed,
};

const CLIMATE_TEMPERATURES: [attribute: string, property: ThermostatProperty][] = [
  ['current_temperature', ThermostatProperty.CurrentTemperature],
  ['temperature', ThermostatProperty.TargetTemperature],
  ['target_temp_low', ThermostatProperty.TargetTemperatureLow],
  ['target_temp_high', ThermostatProperty.TargetTemperatureHigh],
];

const CELSIUS = '°C';

const FAHRENHEIT = '°F';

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

export class HaCoverControl extends CoverControl {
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

  offerFeatures({ supported_features: features = 0, device_class: deviceClass }: HaStateAttributes): void {
    const capabilities = COVER_FEATURES.filter(([bit]) => features & bit).map(([, capability]) => capability);
    if (capabilities.join() !== this.capabilities.join()) this.capabilities = capabilities;
    const kind = Object.values(CoverKind).find((value) => value === deviceClass);
    if (kind && kind !== this.getValue(CoverProperty.Kind)) this.setKind(kind);
  }

  override async updateValue(property: string, value: unknown): Promise<void> {
    // stop is a command, the cover reports where it halted
    if (property !== COVER_STOP) this._writeState({ [property]: value });
    await this.command(property, value);
  }
}

export class HaThermostatControl extends ThermostatControl {
  public haTemperatureUnit = CELSIUS;

  private haStep = 0.5;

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

  apply({ state, attributes }: HaState): void {
    this.offerFeatures(attributes);
    const partial: Record<string, unknown> = {};
    if (isThermostatMode(state)) partial[ThermostatProperty.Mode] = state;
    if (Object.values(ThermostatAction).some((action) => action === attributes.hvac_action)) partial[ThermostatProperty.Action] = attributes.hvac_action;
    for (const [attribute, property] of CLIMATE_TEMPERATURES) {
      const value = attributes[attribute];
      if (typeof value === 'number') partial[property] = this.inCelsius(value);
    }
    if (typeof attributes.current_humidity === 'number') partial[ThermostatProperty.CurrentHumidity] = attributes.current_humidity;
    if (typeof attributes.preset_mode === 'string') partial[ThermostatProperty.Preset] = attributes.preset_mode;
    if (typeof attributes.fan_mode === 'string') partial[ThermostatProperty.FanMode] = attributes.fan_mode;
    this.writeStates(partial);
  }

  override async updateValue(property: string, value: unknown): Promise<void> {
    this._writeState({ [property]: value });
    await this.command(property, this.commandValue(property, value));
  }

  private offerFeatures(attributes: HaStateAttributes): void {
    const { supported_features: features = 0, hvac_modes: modes, min_temp: min, max_temp: max, target_temp_step: step } = attributes;
    const capabilities = [
      ...CLIMATE_FEATURES.filter(([bit]) => features & bit).map(([, capability]) => capability),
      ...(attributes.hvac_action != null ? [ThermostatCapability.Action] : []),
      ...(attributes.current_humidity != null ? [ThermostatCapability.Humidity] : []),
    ];
    if (capabilities.join() !== this.capabilities.join()) this.capabilities = capabilities;

    if (Array.isArray(modes)) this.setPropertySpec(ThermostatProperty.Mode, { values: modes.filter(isThermostatMode) });
    // without a step Home Assistant moves 1 °F or 0.5 °C
    this.haStep = typeof step === 'number' ? step : this.haTemperatureUnit === FAHRENHEIT ? 1 : 0.5;
    if (typeof min === 'number' && typeof max === 'number') {
      const range = {
        min: this.inCelsius(min),
        max: this.inCelsius(max),
        step: this.haTemperatureUnit === FAHRENHEIT ? Math.round((this.haStep / 1.8) * 1000) / 1000 : this.haStep,
      };
      this.setPropertySpec(ThermostatProperty.TargetTemperature, range);
      this.setPropertySpec(ThermostatProperty.TargetTemperatureLow, range);
      this.setPropertySpec(ThermostatProperty.TargetTemperatureHigh, range);
    }
    this.setPropertySpec(ThermostatProperty.Preset, choices(attributes.preset_modes));
    this.setPropertySpec(ThermostatProperty.FanMode, choices(attributes.fan_modes));
  }

  private commandValue(property: string, value: unknown): unknown {
    // Home Assistant sets a range only with both ends
    if (property === THERMOSTAT_LOW || property === THERMOSTAT_HIGH) {
      return [this.inHaUnit(this.getValue(ThermostatProperty.TargetTemperatureLow)), this.inHaUnit(this.getValue(ThermostatProperty.TargetTemperatureHigh))];
    }
    return property === THERMOSTAT_TARGET ? this.inHaUnit(Number(value)) : value;
  }

  private inCelsius(value: number): number {
    return inStoredUnit(value, this.haTemperatureUnit, CELSIUS);
  }

  private inHaUnit(value: number | undefined): number | undefined {
    if (value === undefined) return undefined;
    // the device takes its own steps only, a °C value would land between two °F steps
    const steps = Math.round(fromStoredUnit(value, CELSIUS, this.haTemperatureUnit) / this.haStep);
    return Math.round(steps * this.haStep * 100) / 100;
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

export type HaControl =
  HaLockControl | HaGarageControl | HaCoverControl | HaThermostatControl | HaSecuritySystem | HaSwitchControl | HaOutletControl | HaLightControl | HaSirenControl;

export function controlKindForEntity(state: HaState): ControlKind | undefined {
  const domain = state.entity_id.split('.')[0];
  const deviceClass = state.attributes.device_class ?? '';

  if (domain === 'lock') return 'lock';
  if (domain === 'cover' && ['garage', 'garage_door', 'gate'].includes(deviceClass)) return 'garage';
  if (domain === 'cover') return 'cover';
  if (domain === 'climate') return 'thermostat';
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
    case 'cover': {
      if (control instanceof HaCoverControl) control.offerFeatures(state.attributes);
      control.writeStates(coverState(state));
      break;
    }
    case 'thermostat': {
      if (control instanceof HaThermostatControl) control.apply(state);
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
const COVER_TARGET: string = CoverProperty.TargetState;
const COVER_POSITION: string = CoverProperty.TargetPosition;
const COVER_TILT: string = CoverProperty.TargetTilt;
const COVER_STOP: string = CoverProperty.Stop;
const THERMOSTAT_MODE: string = ThermostatProperty.Mode;
const THERMOSTAT_TARGET: string = ThermostatProperty.TargetTemperature;
const THERMOSTAT_LOW: string = ThermostatProperty.TargetTemperatureLow;
const THERMOSTAT_HIGH: string = ThermostatProperty.TargetTemperatureHigh;
const THERMOSTAT_PRESET: string = ThermostatProperty.Preset;
const THERMOSTAT_FAN_MODE: string = ThermostatProperty.FanMode;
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
    case 'cover':
      if (property === COVER_TARGET) return { domain: 'cover', service: value === CoverState.Open ? 'open_cover' : 'close_cover', data };
      if (property === COVER_POSITION) return { domain: 'cover', service: 'set_cover_position', data: { ...data, position: value } };
      if (property === COVER_TILT) return { domain: 'cover', service: 'set_cover_tilt_position', data: { ...data, tilt_position: value } };
      if (property === COVER_STOP && value) return { domain: 'cover', service: 'stop_cover', data };
      return undefined;
    case 'thermostat': {
      if (property === THERMOSTAT_MODE) return { domain: 'climate', service: 'set_hvac_mode', data: { ...data, hvac_mode: value } };
      if (property === THERMOSTAT_TARGET) return { domain: 'climate', service: 'set_temperature', data: { ...data, temperature: value } };
      if (property === THERMOSTAT_LOW || property === THERMOSTAT_HIGH) {
        const [low, high] = value as [number, number];
        return { domain: 'climate', service: 'set_temperature', data: { ...data, target_temp_low: low, target_temp_high: high } };
      }
      if (property === THERMOSTAT_PRESET) return { domain: 'climate', service: 'set_preset_mode', data: { ...data, preset_mode: value } };
      if (property === THERMOSTAT_FAN_MODE) return { domain: 'climate', service: 'set_fan_mode', data: { ...data, fan_mode: value } };
      return undefined;
    }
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
    case 'cover':
      return new HaCoverControl(name, nativeId, command);
    case 'thermostat':
      return new HaThermostatControl(name, nativeId, command);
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

function coverState({ state, attributes }: HaState): Record<string, unknown> {
  const current = HA_COVER_STATES[state] ?? CoverState.Closed;
  const moving = current === CoverState.Opening || current === CoverState.Closing;
  const partial: Record<string, unknown> = {
    [CoverProperty.CurrentState]: current,
    [CoverProperty.TargetState]: current === CoverState.Open || current === CoverState.Opening ? CoverState.Open : CoverState.Closed,
  };
  const { current_position: position, current_tilt_position: tilt } = attributes;
  if (typeof position === 'number') {
    partial[CoverProperty.CurrentPosition] = position;
    // a moving cover keeps the position it was sent to
    if (!moving) partial[CoverProperty.TargetPosition] = position;
  }
  if (typeof tilt === 'number') {
    partial[CoverProperty.CurrentTilt] = tilt;
    partial[CoverProperty.TargetTilt] = tilt;
  }
  return partial;
}

function isThermostatMode(value: unknown): value is ThermostatMode {
  return Object.values(ThermostatMode).some((mode) => mode === value);
}

function choices(values: unknown): { choices: { label: string; value: string }[] } | undefined {
  return Array.isArray(values) ? { choices: values.map((value) => ({ label: String(value), value: String(value) })) } : undefined;
}
