import {
  AirPurifierCapability,
  AirPurifierControl,
  AirPurifierProperty,
  CoverCapability,
  CoverControl,
  CoverKind,
  CoverProperty,
  CoverState,
  FanCapability,
  FanControl,
  FanDirection,
  FanProperty,
  GarageControl,
  GarageProperty,
  GarageState,
  HumidifierAction,
  HumidifierCapability,
  HumidifierControl,
  HumidifierKind,
  HumidifierProperty,
  LawnMowerActivity,
  LawnMowerCommand,
  LawnMowerControl,
  LawnMowerProperty,
  LightCapability,
  LightColorMode,
  LightControl,
  LightProperty,
  LockControl,
  LockProperty,
  LockState,
  MediaPlayerCapability,
  MediaPlayerCommand,
  MediaPlayerControl,
  MediaPlayerKind,
  MediaPlayerProperty,
  MediaPlayerState,
  OutletControl,
  OutletProperty,
  SceneControl,
  SceneProperty,
  SecuritySystem,
  SecuritySystemProperty,
  SecuritySystemState,
  sensorMeta,
  SensorType,
  SirenControl,
  SirenProperty,
  SwitchControl,
  SwitchProperty,
  ThermostatAction,
  ThermostatCapability,
  ThermostatControl,
  ThermostatMode,
  ThermostatProperty,
  VacuumActivity,
  VacuumCapability,
  VacuumCommand,
  VacuumControl,
  VacuumProperty,
  ValveCapability,
  ValveControl,
  ValveKind,
  ValveProperty,
  ValveState,
  WaterHeaterCapability,
  WaterHeaterControl,
  WaterHeaterMode,
  WaterHeaterProperty,
} from '@camera.ui/sdk';

import { filterMinutes } from './deviceSensors.js';
import { entityUnit, fromStoredUnit, inStoredUnit } from './mapping.js';

import type { LightColor, LoggerService, PropertySpecOverride, SensorOptions } from '@camera.ui/sdk';
import type { PurifierPart } from './deviceSensors.js';
import type { HaClient } from './ha.js';
import type { HaState, HaStateAttributes } from './types.js';

export type ControlKind =
  | 'lock'
  | 'garage'
  | 'cover'
  | 'thermostat'
  | 'fan'
  | 'valve'
  | 'scene'
  | 'humidifier'
  | 'airPurifier'
  | 'waterHeater'
  | 'vacuum'
  | 'lawnMower'
  | 'mediaPlayer'
  | 'securitySystem'
  | 'switch'
  | 'outlet'
  | 'light'
  | 'siren';

export type CommandFn = (property: string, value: unknown, entityId?: string) => Promise<boolean>;

const ARM_FEATURES: [number, SecuritySystemState][] = [
  [1, SecuritySystemState.StayArm],
  [2, SecuritySystemState.AwayArm],
  [4, SecuritySystemState.NightArm],
];

const HA_COLOR_MODES = new Set(['hs', 'xy', 'rgb', 'rgbw', 'rgbww']);

// the EntityFeature bits of Home Assistant's cover, climate, fan, valve, humidifier, water heater, vacuum, lawn mower and media player
const COVER_FEATURES: [number, CoverCapability][] = [
  [4, CoverCapability.Position],
  [8, CoverCapability.Stop],
  [128, CoverCapability.Tilt],
];

const CLIMATE_FEATURES: [number, ThermostatCapability][] = [
  [2, ThermostatCapability.Range],
  [4, ThermostatCapability.TargetHumidity],
  [8, ThermostatCapability.FanMode],
  [16, ThermostatCapability.Preset],
];

const FAN_FEATURES: [number, FanCapability][] = [
  [1, FanCapability.Speed],
  [2, FanCapability.Oscillation],
  [4, FanCapability.Direction],
  [8, FanCapability.Preset],
];

const VALVE_FEATURES: [number, ValveCapability][] = [[4, ValveCapability.Position]];

const HUMIDIFIER_FEATURES: [number, HumidifierCapability][] = [[1, HumidifierCapability.Mode]];

const PURIFIER_FEATURES: [number, AirPurifierCapability][] = [
  [1, AirPurifierCapability.Speed],
  [8, AirPurifierCapability.Preset],
];

const WATER_HEATER_FEATURES: [number, WaterHeaterCapability][] = [[4, WaterHeaterCapability.Away]];

const WATER_HEATER_ON_OFF = 8;

const VACUUM_FEATURES: [number, VacuumCapability][] = [[32, VacuumCapability.FanSpeed]];

const VACUUM_COMMANDS: [number, VacuumCommand][] = [
  [8192, VacuumCommand.Start],
  [4, VacuumCommand.Pause],
  [8, VacuumCommand.Stop],
  [16, VacuumCommand.Dock],
  [512, VacuumCommand.Locate],
  [1024, VacuumCommand.Spot],
];

const LAWN_MOWER_COMMANDS: [number, LawnMowerCommand][] = [
  [1, LawnMowerCommand.Start],
  [2, LawnMowerCommand.Pause],
  [4, LawnMowerCommand.Dock],
];

const MEDIA_PLAYER_FEATURES: [number, MediaPlayerCapability][] = [
  // turning on and off are two features, a toggle needs both
  [128 | 256, MediaPlayerCapability.Power],
  [4, MediaPlayerCapability.Volume],
  [8, MediaPlayerCapability.Mute],
  [2048, MediaPlayerCapability.Source],
];

const MEDIA_PLAYER_COMMANDS: [number, MediaPlayerCommand][] = [
  [16384, MediaPlayerCommand.Play],
  [1, MediaPlayerCommand.Pause],
  [4096, MediaPlayerCommand.Stop],
  [32, MediaPlayerCommand.Next],
  [16, MediaPlayerCommand.Previous],
];

const HA_COVER_STATES: Record<string, CoverState> = {
  open: CoverState.Open,
  opening: CoverState.Opening,
  closing: CoverState.Closing,
  closed: CoverState.Closed,
};

const HA_VALVE_STATES: Record<string, ValveState> = {
  open: ValveState.Open,
  opening: ValveState.Opening,
  closing: ValveState.Closing,
  closed: ValveState.Closed,
};

const HA_MEDIA_PLAYER_STATES: Record<string, MediaPlayerState> = {
  off: MediaPlayerState.Off,
  standby: MediaPlayerState.Off,
  on: MediaPlayerState.On,
  idle: MediaPlayerState.Idle,
  playing: MediaPlayerState.Playing,
  paused: MediaPlayerState.Paused,
  buffering: MediaPlayerState.Buffering,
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

const WATER_TEMPERATURE = sensorMeta(SensorType.WaterHeater)?.properties[WaterHeaterProperty.TargetTemperature];

export interface ServiceCall {
  domain: string;
  service: string;
  data?: Record<string, unknown>;
}

export class HaTemperatureScale {
  public unit = CELSIUS;

  private step = 0.5;

  range({ min_temp: min, max_temp: max, target_temp_step: step }: HaStateAttributes): { min: number; max: number; step: number } | undefined {
    // without a step Home Assistant moves 1 °F or 0.5 °C
    this.step = typeof step === 'number' ? step : this.unit === FAHRENHEIT ? 1 : 0.5;
    if (typeof min !== 'number' || typeof max !== 'number') return undefined;
    return {
      min: this.inCelsius(min),
      max: this.inCelsius(max),
      step: this.unit === FAHRENHEIT ? Math.round((this.step / 1.8) * 1000) / 1000 : this.step,
    };
  }

  inCelsius(value: number): number {
    return inStoredUnit(value, this.unit, CELSIUS);
  }

  inHaUnit(value: number | undefined): number | undefined {
    if (value === undefined) return undefined;
    // the device takes its own steps only, a °C value would land between two °F steps
    const steps = Math.round(fromStoredUnit(value, CELSIUS, this.unit) / this.step);
    return Math.round(steps * this.step * 100) / 100;
  }
}

export class HaLockControl extends LockControl {
  constructor(
    name: string,
    options: SensorOptions,
    private readonly command: CommandFn,
  ) {
    super(name, options);
  }

  writeStates(partial: Record<string, unknown>): void {
    this._writeState(partial);
  }

  protected override async _applyValue(property: string, value: unknown): Promise<void> {
    await commandTarget(this, this.command, property, value);
  }
}

export class HaGarageControl extends GarageControl {
  constructor(
    name: string,
    options: SensorOptions,
    private readonly command: CommandFn,
  ) {
    super(name, options);
  }

  writeStates(partial: Record<string, unknown>): void {
    this._writeState(partial);
  }

  protected override async _applyValue(property: string, value: unknown): Promise<void> {
    await commandTarget(this, this.command, property, value);
  }
}

export class HaCoverControl extends CoverControl {
  constructor(
    name: string,
    options: SensorOptions,
    private readonly command: CommandFn,
  ) {
    super(name, options);
  }

  writeStates(partial: Record<string, unknown>): void {
    this._writeState(partial);
  }

  offerFeatures({ supported_features: features = 0, device_class: deviceClass }: HaStateAttributes): void {
    const capabilities = supported(features, COVER_FEATURES);
    if (capabilities.join() !== this.capabilities.join()) this.capabilities = capabilities;
    const kind = Object.values(CoverKind).find((value) => value === deviceClass);
    if (kind && kind !== this.getValue(CoverProperty.Kind)) this.setKind(kind);
  }

  protected override async _applyValue(property: string, value: unknown): Promise<void> {
    if (property === COVER_STOP) await this.command(property, value);
    else await commandTarget(this, this.command, property, value);
  }
}

export class HaThermostatControl extends ThermostatControl {
  public readonly temperatures = new HaTemperatureScale();

  constructor(
    name: string,
    options: SensorOptions,
    private readonly command: CommandFn,
  ) {
    super(name, options);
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
      if (typeof value === 'number') partial[property] = this.temperatures.inCelsius(value);
    }
    if (typeof attributes.current_humidity === 'number') partial[ThermostatProperty.CurrentHumidity] = attributes.current_humidity;
    if (typeof attributes.humidity === 'number') partial[ThermostatProperty.TargetHumidity] = attributes.humidity;
    if (typeof attributes.preset_mode === 'string') partial[ThermostatProperty.Preset] = attributes.preset_mode;
    if (typeof attributes.fan_mode === 'string') partial[ThermostatProperty.FanMode] = attributes.fan_mode;
    this.writeStates(partial);
  }

  protected override async _applyValue(property: string, value: unknown): Promise<void> {
    await this.command(property, this.commandValue(property, value));
  }

  private offerFeatures(attributes: HaStateAttributes): void {
    const { supported_features: features = 0, hvac_modes: modes } = attributes;
    const capabilities = [
      ...supported(features, CLIMATE_FEATURES),
      ...(attributes.hvac_action != null ? [ThermostatCapability.Action] : []),
      ...(attributes.current_humidity != null ? [ThermostatCapability.Humidity] : []),
    ];
    if (capabilities.join() !== this.capabilities.join()) this.capabilities = capabilities;

    if (Array.isArray(modes)) this.setPropertySpec(ThermostatProperty.Mode, { values: modes.filter(isThermostatMode) });
    const range = this.temperatures.range(attributes);
    if (range) {
      this.setPropertySpec(ThermostatProperty.TargetTemperature, range);
      this.setPropertySpec(ThermostatProperty.TargetTemperatureLow, range);
      this.setPropertySpec(ThermostatProperty.TargetTemperatureHigh, range);
    }
    this.setPropertySpec(ThermostatProperty.TargetHumidity, humidityRange(attributes));
    this.setPropertySpec(ThermostatProperty.Preset, choices(attributes.preset_modes));
    this.setPropertySpec(ThermostatProperty.FanMode, choices(attributes.fan_modes));
  }

  private commandValue(property: string, value: unknown): unknown {
    // Home Assistant sets a range only with both ends
    if (property === THERMOSTAT_LOW || property === THERMOSTAT_HIGH) {
      return [
        this.temperatures.inHaUnit(this.getValue(ThermostatProperty.TargetTemperatureLow)),
        this.temperatures.inHaUnit(this.getValue(ThermostatProperty.TargetTemperatureHigh)),
      ];
    }
    return property === THERMOSTAT_TARGET ? this.temperatures.inHaUnit(Number(value)) : value;
  }
}

export class HaFanControl extends FanControl {
  constructor(
    name: string,
    options: SensorOptions,
    private readonly command: CommandFn,
  ) {
    super(name, options);
  }

  writeStates(partial: Record<string, unknown>): void {
    this._writeState(partial);
  }

  offerFeatures({ supported_features: features = 0, percentage_step: step, preset_modes: presets }: HaStateAttributes): void {
    const capabilities = supported(features, FAN_FEATURES);
    if (capabilities.join() !== this.capabilities.join()) this.capabilities = capabilities;
    this.setPropertySpec(FanProperty.Speed, speedStep(step));
    this.setPropertySpec(FanProperty.Preset, choices(presets));
  }

  protected override async _applyValue(property: string, value: unknown): Promise<void> {
    await this.command(property, value);
  }
}

export class HaValveControl extends ValveControl {
  constructor(
    name: string,
    options: SensorOptions,
    private readonly command: CommandFn,
  ) {
    super(name, options);
  }

  writeStates(partial: Record<string, unknown>): void {
    this._writeState(partial);
  }

  offerFeatures({ supported_features: features = 0, device_class: deviceClass }: HaStateAttributes): void {
    const capabilities = supported(features, VALVE_FEATURES);
    if (capabilities.join() !== this.capabilities.join()) this.capabilities = capabilities;
    const kind = Object.values(ValveKind).find((value) => value === deviceClass);
    if (kind && kind !== this.getValue(ValveProperty.Kind)) this.setKind(kind);
  }

  protected override async _applyValue(property: string, value: unknown): Promise<void> {
    await commandTarget(this, this.command, property, value);
  }
}

export class HaSceneControl extends SceneControl {
  private lastState?: string;

  constructor(
    name: string,
    options: SensorOptions,
    private readonly command: CommandFn,
  ) {
    super(name, options);
  }

  writeStates(partial: Record<string, unknown>): void {
    this._writeState(partial);
  }

  apply({ state }: HaState, live: boolean): void {
    // a scene's state is the time it last ran, a script is on while it runs
    const ran = live && state !== this.lastState && state !== 'off';
    this.lastState = state;
    if (ran) this.activate();
  }

  protected override async _applyValue(property: string, value: unknown): Promise<void> {
    await this.command(property, value);
    await super._applyValue(property, value);
  }
}

export class HaHumidifierControl extends HumidifierControl {
  constructor(
    name: string,
    options: SensorOptions,
    private readonly command: CommandFn,
  ) {
    super(name, options);
  }

  writeStates(partial: Record<string, unknown>): void {
    this._writeState(partial);
  }

  offerFeatures(attributes: HaStateAttributes): void {
    const { supported_features: features = 0, device_class: deviceClass } = attributes;
    const capabilities = [
      ...(attributes.current_humidity != null ? [HumidifierCapability.Humidity] : []),
      ...(attributes.action != null ? [HumidifierCapability.Action] : []),
      ...supported(features, HUMIDIFIER_FEATURES),
    ];
    if (capabilities.join() !== this.capabilities.join()) this.capabilities = capabilities;
    this.setPropertySpec(HumidifierProperty.TargetHumidity, humidityRange(attributes));
    this.setPropertySpec(HumidifierProperty.Mode, choices(attributes.available_modes));
    const kind = Object.values(HumidifierKind).find((value) => value === deviceClass);
    if (kind && kind !== this.getValue(HumidifierProperty.Kind)) this.setKind(kind);
  }

  protected override async _applyValue(property: string, value: unknown): Promise<void> {
    await this.command(property, value);
  }
}

export class HaAirPurifierControl extends AirPurifierControl {
  private parts = new Map<string, PurifierPart>();
  private featureCapabilities: AirPurifierCapability[] = [];
  private autoPreset?: string;
  private presets: string[] = [];
  private filterReadings = new Map<string, number>();
  private haSpeed?: number;

  constructor(
    name: string,
    options: SensorOptions,
    private readonly command: CommandFn,
  ) {
    super(name, options);
  }

  get entityIds(): string[] {
    return [...this.parts.keys()];
  }

  writeStates(partial: Record<string, unknown>): void {
    this._writeState(partial);
  }

  follow(parts: Map<string, PurifierPart>): void {
    this.parts = parts;
    for (const entityId of this.filterReadings.keys()) if (!parts.has(entityId)) this.filterReadings.delete(entityId);
    this.offerCapabilities();
  }

  apply({ state, attributes }: HaState): void {
    const { supported_features: features = 0, percentage, percentage_step: step, preset_modes: presets, preset_mode: preset } = attributes;
    this.featureCapabilities = supported(features, PURIFIER_FEATURES);
    this.presets = Array.isArray(presets) ? presets.map(String) : [];
    this.autoPreset = this.presets.find((value) => value.toLowerCase() === 'auto');
    this.offerCapabilities();
    this.setPropertySpec(AirPurifierProperty.Speed, speedStep(step));
    this.setPropertySpec(AirPurifierProperty.Preset, choices(presets));

    // an off purifier reports 0 %, the slider keeps the last speed
    this.haSpeed = typeof percentage === 'number' && percentage > 0 ? percentage : undefined;
    this.writeStates({
      [AirPurifierProperty.On]: state === 'on',
      [AirPurifierProperty.Speed]: this.haSpeed,
      [AirPurifierProperty.Preset]: typeof preset === 'string' ? preset : undefined,
      [AirPurifierProperty.Auto]: this.autoPreset !== undefined && preset === this.autoPreset,
    });
  }

  applyPart(entityId: string, state: HaState | undefined): void {
    const part = this.parts.get(entityId);
    if (!part || !state || state.state === 'unavailable' || state.state === 'unknown') return;
    if (part === AirPurifierProperty.FilterChange || part === AirPurifierProperty.ChildLock) {
      this.writeStates({ [part]: state.state === 'on' });
      return;
    }
    const value = Number(state.state);
    // run time and total can come in different units, the life left only counts down to zero
    const reading = part === 'filterRunTime' || part === 'filterLifeTime' ? filterMinutes(value, entityUnit(state)) : value;
    if (reading === undefined || !Number.isFinite(reading)) return;
    this.filterReadings.set(entityId, reading);
    this.showFilter();
  }

  protected override async _applyValue(property: string, value: unknown): Promise<void> {
    if (property === PURIFIER_AUTO) {
      await (value ? this.command(PURIFIER_PRESET, this.autoPreset) : this.leaveAuto());
      return;
    }
    await this.command(property, value, property === PURIFIER_CHILD_LOCK ? this.partEntity(AirPurifierProperty.ChildLock) : undefined);
  }

  private async leaveAuto(): Promise<void> {
    // auto is a preset in Home Assistant, a speed or another preset leaves it
    if (this.hasCapability(AirPurifierCapability.Speed)) {
      await this.command(PURIFIER_SPEED, this.haSpeed ?? 50);
      return;
    }
    const other = this.presets.find((preset) => preset !== this.autoPreset);
    if (other) await this.command(PURIFIER_PRESET, other);
  }

  private offerCapabilities(): void {
    const capabilities = [
      ...this.featureCapabilities,
      ...(this.autoPreset ? [AirPurifierCapability.Auto] : []),
      ...(this.partEntity(AirPurifierProperty.ChildLock) ? [AirPurifierCapability.ChildLock] : []),
      ...(this.reportsFilter() ? [AirPurifierCapability.Filter] : []),
    ];
    if (capabilities.join() !== this.capabilities.join()) this.capabilities = capabilities;
  }

  private showFilter(): void {
    const lives = this.readings(AirPurifierProperty.FilterLife);
    const [runTime] = this.readings('filterRunTime');
    const [lifeTime] = this.readings('filterLifeTime');
    if (runTime !== undefined && lifeTime) lives.push(100 - (runTime / lifeTime) * 100);
    // with a HEPA and a carbon filter the one that runs out first counts
    const lowest = lives.length ? Math.min(...lives) : undefined;
    if (lowest !== undefined) this.setFilterLife(lowest);
    if (this.partEntity(AirPurifierProperty.FilterChange)) return;
    const timeLeft = this.readings('filterTimeLeft');
    // purifier apps ask for a new filter at about 10 % life left
    if (lowest !== undefined) this.setFilterChange(lowest <= 10);
    else if (timeLeft.length) this.setFilterChange(Math.min(...timeLeft) <= 0);
  }

  private reportsFilter(): boolean {
    const has = (part: PurifierPart) => this.partEntity(part) !== undefined;
    return has(AirPurifierProperty.FilterLife) || has(AirPurifierProperty.FilterChange) || has('filterTimeLeft') || (has('filterRunTime') && has('filterLifeTime'));
  }

  private readings(part: PurifierPart): number[] {
    return [...this.filterReadings].filter(([entityId]) => this.parts.get(entityId) === part).map(([, value]) => value);
  }

  private partEntity(part: PurifierPart): string | undefined {
    return [...this.parts].find(([, candidate]) => candidate === part)?.[0];
  }
}

export class HaWaterHeaterControl extends WaterHeaterControl {
  public readonly temperatures = new HaTemperatureScale();

  private operations: string[] = [];
  private onOff = false;
  // the last operation without a camera.ui name, on goes back to it
  private unnamed?: string;

  constructor(
    name: string,
    options: SensorOptions,
    private readonly command: CommandFn,
  ) {
    super(name, options);
  }

  writeStates(partial: Record<string, unknown>): void {
    this._writeState(partial);
  }

  apply({ state, attributes }: HaState): void {
    this.offerFeatures(attributes);
    const { current_temperature: current, temperature: target, away_mode: away } = attributes;
    const partial: Record<string, unknown> = {};
    const mode = this.modeOf(state);
    if (mode) partial[WaterHeaterProperty.Mode] = mode;
    if (typeof current === 'number') partial[WaterHeaterProperty.CurrentTemperature] = this.temperatures.inCelsius(current);
    if (typeof target === 'number') partial[WaterHeaterProperty.TargetTemperature] = this.temperatures.inCelsius(target);
    if (typeof away === 'string') partial[WaterHeaterProperty.Away] = away === 'on';
    this.writeStates(partial);
  }

  protected override async _applyValue(property: string, value: unknown): Promise<void> {
    if (property === WATER_HEATER_MODE) return await this.switchMode(value as WaterHeaterMode, this.mode);
    await this.command(property, property === WATER_HEATER_TARGET ? this.temperatures.inHaUnit(Number(value)) : value);
  }

  private async switchMode(mode: WaterHeaterMode, before: WaterHeaterMode): Promise<void> {
    const operation = this.operationOf(mode);
    // without an off operation the heater turns off and on as a whole
    if (this.onOff && !this.operations.includes(WaterHeaterMode.Off)) {
      if (mode === WaterHeaterMode.Off) {
        await this.command(WATER_HEATER_POWER, false);
        return;
      }
      if (before === WaterHeaterMode.Off) await this.command(WATER_HEATER_POWER, true);
    }
    if (operation) await this.command(WATER_HEATER_MODE, operation);
  }

  private operationOf(mode: WaterHeaterMode): string | undefined {
    if (this.operations.includes(mode)) return mode;
    if (mode !== WaterHeaterMode.On) return undefined;
    const unnamed = this.operations.filter((operation) => !isWaterHeaterMode(operation));
    return unnamed.find((operation) => operation === this.unnamed) ?? unnamed[0];
  }

  private modeOf(state: string): WaterHeaterMode | undefined {
    if (isWaterHeaterMode(state)) return state;
    if (state === 'unknown') return undefined;
    // Home Assistant counts every operation but off as running
    this.unnamed = state;
    return WaterHeaterMode.On;
  }

  private offeredModes(): WaterHeaterMode[] {
    const modes = new Set(this.operations.map((operation) => (isWaterHeaterMode(operation) ? operation : WaterHeaterMode.On)));
    if (!this.onOff) return [...modes];
    if (!modes.size) modes.add(WaterHeaterMode.On);
    return [...modes.add(WaterHeaterMode.Off)];
  }

  private offerFeatures(attributes: HaStateAttributes): void {
    const features = attributes.supported_features ?? 0;
    const capabilities = supported(features, WATER_HEATER_FEATURES);
    if (capabilities.join() !== this.capabilities.join()) this.capabilities = capabilities;

    this.onOff = (features & WATER_HEATER_ON_OFF) !== 0;
    this.operations = Array.isArray(attributes.operation_list) ? attributes.operation_list.map(String) : [];
    this.setPropertySpec(WaterHeaterProperty.Mode, enumValues(this.offeredModes()));
    const range = this.temperatures.range(attributes);
    if (!range) return;
    // the host drops a limit outside the type's range
    this.setPropertySpec(WaterHeaterProperty.TargetTemperature, {
      ...range,
      min: Math.max(range.min, WATER_TEMPERATURE?.min ?? -Infinity),
      max: Math.min(range.max, WATER_TEMPERATURE?.max ?? Infinity),
    });
  }
}

export class HaVacuumControl extends VacuumControl {
  constructor(
    name: string,
    options: SensorOptions,
    private readonly command: CommandFn,
  ) {
    super(name, options);
  }

  writeStates(partial: Record<string, unknown>): void {
    this._writeState(partial);
  }

  apply({ state, attributes }: HaState): void {
    this.offerFeatures(attributes);
    if (isVacuumActivity(state)) this.setActivity(state);
    if (typeof attributes.fan_speed === 'string') this.writeStates({ [VacuumProperty.FanSpeed]: attributes.fan_speed });
  }

  override async start(): Promise<void> {
    await this.command(VACUUM_COMMAND, VacuumCommand.Start);
    await super.start();
  }

  override async pause(): Promise<void> {
    await this.command(VACUUM_COMMAND, VacuumCommand.Pause);
    await super.pause();
  }

  override async stop(): Promise<void> {
    await this.command(VACUUM_COMMAND, VacuumCommand.Stop);
    await super.stop();
  }

  override async dock(): Promise<void> {
    await this.command(VACUUM_COMMAND, VacuumCommand.Dock);
    await super.dock();
  }

  override async locate(): Promise<void> {
    await this.command(VACUUM_COMMAND, VacuumCommand.Locate);
    await super.locate();
  }

  override async spot(): Promise<void> {
    await this.command(VACUUM_COMMAND, VacuumCommand.Spot);
    await super.spot();
  }

  override async setFanSpeed(value: string): Promise<void> {
    await this.command(VACUUM_FAN_SPEED, value);
    await super.setFanSpeed(value);
  }

  private offerFeatures({ supported_features: features = 0, fan_speed_list: speeds }: HaStateAttributes): void {
    this.setPropertySpec(VacuumProperty.Command, { values: supported(features, VACUUM_COMMANDS) });
    const fanSpeeds = Array.isArray(speeds) ? speeds.map(String) : [];
    const capabilities = fanSpeeds.length ? supported(features, VACUUM_FEATURES) : [];
    if (capabilities.join() !== this.capabilities.join()) this.capabilities = capabilities;
    this.setPropertySpec(VacuumProperty.FanSpeed, capabilities.includes(VacuumCapability.FanSpeed) ? choices(fanSpeeds) : undefined);
  }
}

export class HaLawnMowerControl extends LawnMowerControl {
  constructor(
    name: string,
    options: SensorOptions,
    private readonly command: CommandFn,
  ) {
    super(name, options);
  }

  writeStates(partial: Record<string, unknown>): void {
    this._writeState(partial);
  }

  apply({ state, attributes }: HaState): void {
    this.setPropertySpec(LawnMowerProperty.Command, { values: supported(attributes.supported_features ?? 0, LAWN_MOWER_COMMANDS) });
    if (isLawnMowerActivity(state)) this.setActivity(state);
  }

  override async start(): Promise<void> {
    await this.command(LAWN_MOWER_COMMAND, LawnMowerCommand.Start);
    await super.start();
  }

  override async pause(): Promise<void> {
    await this.command(LAWN_MOWER_COMMAND, LawnMowerCommand.Pause);
    await super.pause();
  }

  override async dock(): Promise<void> {
    await this.command(LAWN_MOWER_COMMAND, LawnMowerCommand.Dock);
    await super.dock();
  }
}

export class HaMediaPlayerControl extends MediaPlayerControl {
  constructor(
    name: string,
    options: SensorOptions,
    private readonly command: CommandFn,
  ) {
    super(name, options);
  }

  writeStates(partial: Record<string, unknown>): void {
    this._writeState(partial);
  }

  apply({ state, attributes }: HaState): void {
    this.offerFeatures(attributes);
    const playerState = HA_MEDIA_PLAYER_STATES[state];
    if (playerState) this.setState(playerState);
    const { volume_level: volume, is_volume_muted: muted, source, media_title: title, media_artist: artist } = attributes;
    // an off player reports none of these, volume, mute and source keep their last value
    const partial: Record<string, unknown> = {};
    if (typeof volume === 'number') partial[MediaPlayerProperty.Volume] = Math.round(volume * 100);
    if (typeof muted === 'boolean') partial[MediaPlayerProperty.Muted] = muted;
    if (typeof source === 'string') partial[MediaPlayerProperty.Source] = source;
    this.writeStates(partial);
    // an empty string clears what played, undefined would keep it
    this.setNowPlaying(typeof title === 'string' ? title : '', typeof artist === 'string' ? artist : '');
  }

  override async setOn(): Promise<void> {
    await this.command(MEDIA_PLAYER_ON, true);
    await super.setOn();
  }

  override async setOff(): Promise<void> {
    await this.command(MEDIA_PLAYER_ON, false);
    await super.setOff();
  }

  override async play(): Promise<void> {
    await this.command(MEDIA_PLAYER_COMMAND, MediaPlayerCommand.Play);
    await super.play();
  }

  override async pause(): Promise<void> {
    await this.command(MEDIA_PLAYER_COMMAND, MediaPlayerCommand.Pause);
    await super.pause();
  }

  override async stop(): Promise<void> {
    await this.command(MEDIA_PLAYER_COMMAND, MediaPlayerCommand.Stop);
    await super.stop();
  }

  override async next(): Promise<void> {
    await this.command(MEDIA_PLAYER_COMMAND, MediaPlayerCommand.Next);
    await super.next();
  }

  override async previous(): Promise<void> {
    await this.command(MEDIA_PLAYER_COMMAND, MediaPlayerCommand.Previous);
    await super.previous();
  }

  override async setVolume(volume: number): Promise<void> {
    await this.command(MEDIA_PLAYER_VOLUME, volume);
    await super.setVolume(volume);
  }

  override async setMuted(muted: boolean): Promise<void> {
    await this.command(MEDIA_PLAYER_MUTED, muted);
    await super.setMuted(muted);
  }

  override async setSource(value: string): Promise<void> {
    await this.command(MEDIA_PLAYER_SOURCE, value);
    await super.setSource(value);
  }

  private offerFeatures({ supported_features: features = 0, source_list: list, device_class: deviceClass }: HaStateAttributes): void {
    this.setPropertySpec(MediaPlayerProperty.Command, { values: supported(features, MEDIA_PLAYER_COMMANDS) });
    const listed = Array.isArray(list) ? list.map(String) : [];
    // an off player lists no sources, its inputs stay
    const sources = listed.length ? listed : this.knownSources();
    const capabilities = [
      ...supported(features, MEDIA_PLAYER_FEATURES).filter((capability) => capability !== MediaPlayerCapability.Source || sources.length > 0),
      MediaPlayerCapability.NowPlaying,
    ];
    if (capabilities.join() !== this.capabilities.join()) this.capabilities = capabilities;
    // the list holds the names Home Assistant shows
    this.setPropertySpec(MediaPlayerProperty.Source, capabilities.includes(MediaPlayerCapability.Source) ? choices(sources, (name) => name) : undefined);
    const kind = Object.values(MediaPlayerKind).find((value) => value === deviceClass);
    if (kind && kind !== this.kind) this.setKind(kind);
  }

  private knownSources(): string[] {
    return (this.propertySpecs[MediaPlayerProperty.Source]?.choices ?? []).map((choice) => String(choice.value));
  }
}

export class HaSecuritySystem extends SecuritySystem {
  constructor(
    name: string,
    options: SensorOptions,
    private readonly command: CommandFn,
  ) {
    super(name, options);
  }

  writeStates(partial: Record<string, unknown>): void {
    this._writeState(partial);
  }

  offerModes(supportedFeatures: number): void {
    const armable = supported(supportedFeatures, ARM_FEATURES);
    this.setPropertySpec(SecuritySystemProperty.TargetState, { values: [...armable, SecuritySystemState.Disarmed] });
  }

  protected override async _applyValue(property: string, value: unknown): Promise<void> {
    await commandTarget(this, this.command, property, value);
  }
}

export class HaSwitchControl extends SwitchControl {
  constructor(
    name: string,
    options: SensorOptions,
    private readonly command: CommandFn,
  ) {
    super(name, options);
  }

  writeStates(partial: Record<string, unknown>): void {
    this._writeState(partial);
  }

  protected override async _applyValue(property: string, value: unknown): Promise<void> {
    await this.command(property, value);
  }
}

export class HaOutletControl extends OutletControl {
  constructor(
    name: string,
    options: SensorOptions,
    private readonly command: CommandFn,
  ) {
    super(name, options);
  }

  writeStates(partial: Record<string, unknown>): void {
    this._writeState(partial);
  }

  protected override async _applyValue(property: string, value: unknown): Promise<void> {
    await this.command(property, value);
  }
}

export class HaLightControl extends LightControl {
  constructor(
    name: string,
    options: SensorOptions,
    private readonly command: CommandFn,
  ) {
    super(name, options);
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

  protected override async _applyValue(property: string, value: unknown): Promise<void> {
    await this.command(property, value);
  }
}

export class HaSirenControl extends SirenControl {
  constructor(
    name: string,
    options: SensorOptions,
    private readonly command: CommandFn,
  ) {
    super(name, options);
  }

  writeStates(partial: Record<string, unknown>): void {
    this._writeState(partial);
  }

  protected override async _applyValue(property: string, value: unknown): Promise<void> {
    await this.command(property, value);
  }
}

export type HaControl =
  | HaLockControl
  | HaGarageControl
  | HaCoverControl
  | HaThermostatControl
  | HaFanControl
  | HaValveControl
  | HaSceneControl
  | HaHumidifierControl
  | HaAirPurifierControl
  | HaWaterHeaterControl
  | HaVacuumControl
  | HaLawnMowerControl
  | HaMediaPlayerControl
  | HaSecuritySystem
  | HaSwitchControl
  | HaOutletControl
  | HaLightControl
  | HaSirenControl;

export function controlKindForEntity(state: HaState): ControlKind | undefined {
  const domain = state.entity_id.split('.')[0];
  const deviceClass = state.attributes.device_class ?? '';

  if (domain === 'lock') return 'lock';
  if (domain === 'cover' && ['garage', 'garage_door', 'gate'].includes(deviceClass)) return 'garage';
  if (domain === 'cover') return 'cover';
  if (domain === 'climate') return 'thermostat';
  if (domain === 'fan') return 'fan';
  if (domain === 'valve') return 'valve';
  if (domain === 'scene' || domain === 'script') return 'scene';
  if (domain === 'humidifier') return 'humidifier';
  if (domain === 'water_heater') return 'waterHeater';
  if (domain === 'vacuum') return 'vacuum';
  if (domain === 'lawn_mower') return 'lawnMower';
  if (domain === 'media_player') return 'mediaPlayer';
  if (domain === 'alarm_control_panel') return 'securitySystem';
  if (domain === 'switch' && deviceClass === 'outlet') return 'outlet';
  if (domain === 'switch' || domain === 'input_boolean') return 'switch';
  if (domain === 'light') return 'light';
  if (domain === 'siren') return 'siren';
  return undefined;
}

export function applyControlState(kind: ControlKind, control: HaControl, state: HaState, live: boolean): void {
  switch (kind) {
    case 'lock': {
      // a jammed lock keeps the target it was stuck on the way to
      if (state.state === 'jammed') {
        control.writeStates({ [LockProperty.CurrentState]: LockState.Jammed });
        break;
      }
      // a moving lock is still where it started, the target is where it goes
      const current = state.state === 'locked' || state.state === 'unlocking' ? LockState.Secured : LockState.Unsecured;
      const target = state.state === 'locked' || state.state === 'locking' ? LockState.Secured : LockState.Unsecured;
      control.writeStates({ [LockProperty.CurrentState]: current, [LockProperty.TargetState]: target });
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
    case 'fan': {
      if (control instanceof HaFanControl) control.offerFeatures(state.attributes);
      control.writeStates(fanState(state));
      break;
    }
    case 'valve': {
      if (control instanceof HaValveControl) control.offerFeatures(state.attributes);
      control.writeStates(valveState(state));
      break;
    }
    case 'scene': {
      if (control instanceof HaSceneControl) control.apply(state, live);
      break;
    }
    case 'humidifier': {
      if (control instanceof HaHumidifierControl) control.offerFeatures(state.attributes);
      control.writeStates(humidifierState(state));
      break;
    }
    case 'airPurifier': {
      if (control instanceof HaAirPurifierControl) control.apply(state);
      break;
    }
    case 'waterHeater': {
      if (control instanceof HaWaterHeaterControl) control.apply(state);
      break;
    }
    case 'vacuum': {
      if (control instanceof HaVacuumControl) control.apply(state);
      break;
    }
    case 'lawnMower': {
      if (control instanceof HaLawnMowerControl) control.apply(state);
      break;
    }
    case 'mediaPlayer': {
      if (control instanceof HaMediaPlayerControl) control.apply(state);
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
const THERMOSTAT_HUMIDITY: string = ThermostatProperty.TargetHumidity;
const FAN_ON: string = FanProperty.On;
const FAN_SPEED: string = FanProperty.Speed;
const FAN_DIRECTION: string = FanProperty.Direction;
const FAN_OSCILLATING: string = FanProperty.Oscillating;
const FAN_PRESET: string = FanProperty.Preset;
const VALVE_TARGET: string = ValveProperty.TargetState;
const VALVE_POSITION: string = ValveProperty.TargetPosition;
const SCENE_ACTIVE: string = SceneProperty.Active;
const HUMIDIFIER_ON: string = HumidifierProperty.On;
const HUMIDIFIER_TARGET: string = HumidifierProperty.TargetHumidity;
const HUMIDIFIER_MODE: string = HumidifierProperty.Mode;
const PURIFIER_SPEED: string = AirPurifierProperty.Speed;
const PURIFIER_AUTO: string = AirPurifierProperty.Auto;
const PURIFIER_PRESET: string = AirPurifierProperty.Preset;
const PURIFIER_CHILD_LOCK: string = AirPurifierProperty.ChildLock;
const WATER_HEATER_MODE: string = WaterHeaterProperty.Mode;
const WATER_HEATER_TARGET: string = WaterHeaterProperty.TargetTemperature;
const WATER_HEATER_AWAY: string = WaterHeaterProperty.Away;
// turning on and off has no property of its own
const WATER_HEATER_POWER = 'power';
const VACUUM_COMMAND: string = VacuumProperty.Command;
const VACUUM_FAN_SPEED: string = VacuumProperty.FanSpeed;
const LAWN_MOWER_COMMAND: string = LawnMowerProperty.Command;
const MEDIA_PLAYER_ON: string = MediaPlayerProperty.On;
const MEDIA_PLAYER_COMMAND: string = MediaPlayerProperty.Command;
const MEDIA_PLAYER_VOLUME: string = MediaPlayerProperty.Volume;
const MEDIA_PLAYER_MUTED: string = MediaPlayerProperty.Muted;
const MEDIA_PLAYER_SOURCE: string = MediaPlayerProperty.Source;
const SECURITY_TARGET: string = SecuritySystemProperty.TargetState;
const SWITCH_ON: string = SwitchProperty.On;
const OUTLET_ON: string = OutletProperty.On;
const LIGHT_ON: string = LightProperty.On;
const LIGHT_BRIGHTNESS: string = LightProperty.Brightness;
const LIGHT_COLOR_TEMPERATURE: string = LightProperty.ColorTemperature;
const LIGHT_COLOR: string = LightProperty.Color;
const SIREN_ACTIVE: string = SirenProperty.Active;

async function commandTarget(control: HaControl, command: CommandFn, property: string, value: unknown): Promise<void> {
  if (await command(property, value)) control.writeStates({ [property]: value });
}

export async function sendCommand(client: HaClient, logger: LoggerService, kind: ControlKind, entityId: string, property: string, value: unknown): Promise<boolean> {
  const call = commandToService(kind, entityId, property, value);
  if (!call) return false;
  try {
    await client.callService(call.domain, call.service, call.data ?? {});
  } catch (error) {
    logger.error(`Command for ${entityId} failed:`, error);
    throw error;
  }
  return true;
}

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
      if (property === THERMOSTAT_HUMIDITY) return { domain: 'climate', service: 'set_humidity', data: { ...data, humidity: value } };
      return undefined;
    }
    case 'fan':
      if (property === FAN_ON) return { domain: 'fan', service: value ? 'turn_on' : 'turn_off', data };
      if (property === FAN_SPEED) return { domain: 'fan', service: 'set_percentage', data: { ...data, percentage: value } };
      if (property === FAN_DIRECTION) return { domain: 'fan', service: 'set_direction', data: { ...data, direction: value } };
      if (property === FAN_OSCILLATING) return { domain: 'fan', service: 'oscillate', data: { ...data, oscillating: value } };
      if (property === FAN_PRESET) return { domain: 'fan', service: 'set_preset_mode', data: { ...data, preset_mode: value } };
      return undefined;
    case 'valve':
      if (property === VALVE_TARGET) return { domain: 'valve', service: value === ValveState.Open ? 'open_valve' : 'close_valve', data };
      if (property === VALVE_POSITION) return { domain: 'valve', service: 'set_valve_position', data: { ...data, position: value } };
      return undefined;
    case 'scene':
      if (property !== SCENE_ACTIVE || !value) return undefined;
      return { domain: entityId.split('.')[0], service: 'turn_on', data };
    case 'humidifier':
      if (property === HUMIDIFIER_ON) return { domain: 'humidifier', service: value ? 'turn_on' : 'turn_off', data };
      if (property === HUMIDIFIER_TARGET) return { domain: 'humidifier', service: 'set_humidity', data: { ...data, humidity: value } };
      if (property === HUMIDIFIER_MODE) return { domain: 'humidifier', service: 'set_mode', data: { ...data, mode: value } };
      return undefined;
    case 'airPurifier':
      if (property === PURIFIER_CHILD_LOCK) return { domain: 'switch', service: value ? 'turn_on' : 'turn_off', data };
      // a purifier is a fan entity, its on, speed and preset carry the fan's names
      return commandToService('fan', entityId, property, value);
    case 'waterHeater':
      if (property === WATER_HEATER_MODE) return { domain: 'water_heater', service: 'set_operation_mode', data: { ...data, operation_mode: value } };
      if (property === WATER_HEATER_TARGET) return { domain: 'water_heater', service: 'set_temperature', data: { ...data, temperature: value } };
      if (property === WATER_HEATER_AWAY) return { domain: 'water_heater', service: 'set_away_mode', data: { ...data, away_mode: value } };
      if (property === WATER_HEATER_POWER) return { domain: 'water_heater', service: value ? 'turn_on' : 'turn_off', data };
      return undefined;
    case 'vacuum': {
      if (property === VACUUM_FAN_SPEED) return { domain: 'vacuum', service: 'set_fan_speed', data: { ...data, fan_speed: value } };
      if (property !== VACUUM_COMMAND) return undefined;
      const services: Record<string, string> = {
        [VacuumCommand.Start]: 'start',
        [VacuumCommand.Pause]: 'pause',
        [VacuumCommand.Stop]: 'stop',
        [VacuumCommand.Dock]: 'return_to_base',
        [VacuumCommand.Locate]: 'locate',
        [VacuumCommand.Spot]: 'clean_spot',
      };
      const service = services[value as string];
      return service ? { domain: 'vacuum', service, data } : undefined;
    }
    case 'lawnMower': {
      if (property !== LAWN_MOWER_COMMAND) return undefined;
      const services: Record<string, string> = {
        [LawnMowerCommand.Start]: 'start_mowing',
        [LawnMowerCommand.Pause]: 'pause',
        [LawnMowerCommand.Dock]: 'dock',
      };
      const service = services[value as string];
      return service ? { domain: 'lawn_mower', service, data } : undefined;
    }
    case 'mediaPlayer': {
      if (property === MEDIA_PLAYER_ON) return { domain: 'media_player', service: value ? 'turn_on' : 'turn_off', data };
      if (property === MEDIA_PLAYER_VOLUME) return { domain: 'media_player', service: 'volume_set', data: { ...data, volume_level: Number(value) / 100 } };
      if (property === MEDIA_PLAYER_MUTED) return { domain: 'media_player', service: 'volume_mute', data: { ...data, is_volume_muted: value } };
      if (property === MEDIA_PLAYER_SOURCE) return { domain: 'media_player', service: 'select_source', data: { ...data, source: value } };
      if (property !== MEDIA_PLAYER_COMMAND) return undefined;
      const services: Record<string, string> = {
        [MediaPlayerCommand.Play]: 'media_play',
        [MediaPlayerCommand.Pause]: 'media_pause',
        [MediaPlayerCommand.Stop]: 'media_stop',
        [MediaPlayerCommand.Next]: 'media_next_track',
        [MediaPlayerCommand.Previous]: 'media_previous_track',
      };
      const service = services[value as string];
      return service ? { domain: 'media_player', service, data } : undefined;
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

export function createControl(kind: ControlKind, name: string, options: SensorOptions, command: CommandFn): HaControl {
  switch (kind) {
    case 'lock':
      return new HaLockControl(name, options, command);
    case 'garage':
      return new HaGarageControl(name, options, command);
    case 'cover':
      return new HaCoverControl(name, options, command);
    case 'thermostat':
      return new HaThermostatControl(name, options, command);
    case 'fan':
      return new HaFanControl(name, options, command);
    case 'valve':
      return new HaValveControl(name, options, command);
    case 'scene':
      return new HaSceneControl(name, options, command);
    case 'humidifier':
      return new HaHumidifierControl(name, options, command);
    case 'airPurifier':
      return new HaAirPurifierControl(name, options, command);
    case 'waterHeater':
      return new HaWaterHeaterControl(name, options, command);
    case 'vacuum':
      return new HaVacuumControl(name, options, command);
    case 'lawnMower':
      return new HaLawnMowerControl(name, options, command);
    case 'mediaPlayer':
      return new HaMediaPlayerControl(name, options, command);
    case 'securitySystem':
      return new HaSecuritySystem(name, options, command);
    case 'switch':
      return new HaSwitchControl(name, options, command);
    case 'outlet':
      return new HaOutletControl(name, options, command);
    case 'light':
      return new HaLightControl(name, options, command);
    case 'siren':
      return new HaSirenControl(name, options, command);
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

function fanState({ state, attributes }: HaState): Record<string, unknown> {
  const { percentage, oscillating, preset_mode: preset } = attributes;
  const partial: Record<string, unknown> = { [FanProperty.On]: state === 'on' };
  // an off fan reports 0 %, the slider keeps the last speed
  if (typeof percentage === 'number' && percentage > 0) partial[FanProperty.Speed] = percentage;
  const direction = Object.values(FanDirection).find((value) => value === attributes.direction);
  if (direction) partial[FanProperty.Direction] = direction;
  if (typeof oscillating === 'boolean') partial[FanProperty.Oscillating] = oscillating;
  if (typeof preset === 'string') partial[FanProperty.Preset] = preset;
  return partial;
}

function valveState({ state, attributes }: HaState): Record<string, unknown> {
  const current = HA_VALVE_STATES[state] ?? ValveState.Closed;
  const moving = current === ValveState.Opening || current === ValveState.Closing;
  const partial: Record<string, unknown> = {
    [ValveProperty.CurrentState]: current,
    [ValveProperty.TargetState]: current === ValveState.Open || current === ValveState.Opening ? ValveState.Open : ValveState.Closed,
  };
  const position = attributes.current_position;
  if (typeof position === 'number') {
    partial[ValveProperty.CurrentPosition] = position;
    if (!moving) partial[ValveProperty.TargetPosition] = position;
  }
  return partial;
}

function humidifierState({ state, attributes }: HaState): Record<string, unknown> {
  const { humidity, current_humidity: current, mode } = attributes;
  const partial: Record<string, unknown> = { [HumidifierProperty.On]: state === 'on' };
  if (typeof humidity === 'number') partial[HumidifierProperty.TargetHumidity] = humidity;
  if (typeof current === 'number') partial[HumidifierProperty.CurrentHumidity] = current;
  const action = Object.values(HumidifierAction).find((value) => value === attributes.action);
  if (action) partial[HumidifierProperty.Action] = action;
  if (typeof mode === 'string') partial[HumidifierProperty.Mode] = mode;
  return partial;
}

function supported<T>(features: number, table: [number, T][]): T[] {
  return table.filter(([bits]) => (features & bits) === bits).map(([, value]) => value);
}

function isThermostatMode(value: unknown): value is ThermostatMode {
  return Object.values(ThermostatMode).some((mode) => mode === value);
}

function isWaterHeaterMode(value: unknown): value is WaterHeaterMode {
  return Object.values(WaterHeaterMode).some((mode) => mode === value);
}

function isVacuumActivity(value: unknown): value is VacuumActivity {
  return Object.values(VacuumActivity).some((activity) => activity === value);
}

function isLawnMowerActivity(value: unknown): value is LawnMowerActivity {
  return Object.values(LawnMowerActivity).some((activity) => activity === value);
}

function enumValues(values: string[]): PropertySpecOverride | undefined {
  // the host drops an empty list with a warning
  return values.length ? { values } : undefined;
}

function speedStep(step: unknown): PropertySpecOverride | undefined {
  // rounded down, a step above 100 / speeds would skip a speed
  return typeof step === 'number' ? { step: Math.floor(step) } : undefined;
}

function humidityRange({ min_humidity: min, max_humidity: max, target_humidity_step: step }: HaStateAttributes): PropertySpecOverride | undefined {
  if (typeof min !== 'number' || typeof max !== 'number') return undefined;
  return typeof step === 'number' ? { min, max, step } : { min, max };
}

function choices(values: unknown, label = choiceLabel): { choices: { label: string; value: string }[] } | undefined {
  return Array.isArray(values) ? { choices: values.map((value) => ({ label: label(String(value)), value: String(value) })) } : undefined;
}

function choiceLabel(value: string): string {
  const words = value.replaceAll('_', ' ');
  return words.charAt(0).toUpperCase() + words.slice(1);
}
