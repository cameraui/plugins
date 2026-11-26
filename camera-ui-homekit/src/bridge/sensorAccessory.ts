import {
  AccessProperty,
  AccessResult,
  AirPurifierCapability,
  AirPurifierProperty,
  AirPurifierState,
  AirQualityCapability,
  AirQualityLevel,
  AirQualityProperty,
  ButtonPress,
  ButtonProperty,
  CarbonDioxideProperty,
  CarbonMonoxideProperty,
  ChimeProperty,
  ContactProperty,
  CoverCapability,
  CoverKind,
  CoverProperty,
  CoverState,
  DisplayCapability,
  DisplayProperty,
  DoorbellProperty,
  FanCapability,
  FanDirection,
  FanProperty,
  GarageProperty,
  GarageState,
  GlassBreakProperty,
  HumidifierAction,
  HumidifierCapability,
  HumidifierKind,
  HumidifierProperty,
  HumidityProperty,
  IlluminanceProperty,
  LawnMowerActivity,
  LawnMowerCommand,
  LeakProperty,
  LightCapability,
  LightColorMode,
  LightProperty,
  LockProperty,
  LockState,
  MotionProperty,
  OccupancyProperty,
  OutletCapability,
  OutletProperty,
  PresenceProperty,
  SceneProperty,
  SecuritySystemProperty,
  SecuritySystemState,
  sensorMeta,
  SensorType,
  SirenProperty,
  SmokeProperty,
  SwitchProperty,
  TemperatureProperty,
  ThermostatAction,
  ThermostatCapability,
  ThermostatMode,
  ThermostatProperty,
  UnitSystem,
  VacuumActivity,
  VacuumCommand,
  VacuumProperty,
  ValveCapability,
  ValveKind,
  ValveProperty,
  ValveState,
  VibrationProperty,
  WaterHeaterMode,
  WaterHeaterProperty,
} from '@camera.ui/sdk';

import { Categories, Characteristic, ColorUtils, Perms, Service } from '../hap.js';
import { bindBatteryCharacteristics } from '../utils/battery.js';
import {
  followReachability,
  generateValidAccessoryName,
  isAirPurifierControl,
  isBatteryInfo,
  isCoverControl,
  isHumidifierControl,
  isLawnMowerControl,
  isLightControl,
  isThermostatControl,
  isVacuumControl,
  isValveControl,
  isWaterHeaterControl,
  writeSensor,
} from '../utils/utils.js';

import type {
  AirPurifierControlLike,
  BatteryInfoLike,
  CoverControlLike,
  Disposable,
  HumidifierControlLike,
  LawnMowerControlLike,
  LightColor,
  LightControlLike,
  LoggerService,
  SensorLike,
  SensorPropertyChoice,
  SensorPropertySpec,
  ThermostatControlLike,
  VacuumControlLike,
  ValveControlLike,
  WaterHeaterControlLike,
} from '@camera.ui/sdk';
import type { Accessory, CharacteristicProps, CharacteristicValue } from '../hap.js';
import type { HomeKitSensorType } from './sensorTypes.js';

type HAPServiceConstructor = any;

type HAPCharacteristicConstructor = any;

interface PropertyBinding {
  property: string;
  characteristic: HAPCharacteristicConstructor;
  defaultValue: CharacteristicValue;
  toHAP?: (value: unknown) => CharacteristicValue;
  fromHAP?: (value: CharacteristicValue) => unknown;
  props?: { minValue?: number; maxValue?: number };
  writable?: boolean;
  capability?: string;
}

type CommandProps = Pick<CharacteristicProps, 'minValue' | 'maxValue' | 'minStep' | 'validValues'>;

interface TriggerBinding {
  property: string;
  characteristic: HAPCharacteristicConstructor;
  toEvent: (value: unknown) => number | undefined;
}

interface SensorServiceConfig {
  serviceType: HAPServiceConstructor;
  typeName: string;
  category: Categories;
  bindings: PropertyBinding[];
  trigger?: TriggerBinding;
}

const LIGHT = 'light';
const BATTERY = 'battery';
const DISPLAY = 'display';
const NOT_EXPORTED = 'not exported';
const COVER = 'cover';
const THERMOSTAT = 'thermostat';
const VALVE = 'valve';
const HUMIDIFIER = 'humidifier';
const AIR_PURIFIER = 'air purifier';
const WATER_HEATER = 'water heater';
const ROBOT = 'robot';

// HomeKit takes color temperatures from 140 to 500 mired
const MIRED_MIN = 140;
const MIRED_MAX = 500;

// the Home app sends hue and saturation as two writes, the light gets them as one color
const COLOR_WRITE_WINDOW = 50;

// HomeKit takes valve durations up to an hour
const VALVE_DURATION_MAX = 3600;

type SensorService =
  | SensorServiceConfig
  | typeof LIGHT
  | typeof BATTERY
  | typeof DISPLAY
  | typeof COVER
  | typeof THERMOSTAT
  | typeof VALVE
  | typeof HUMIDIFIER
  | typeof AIR_PURIFIER
  | typeof WATER_HEATER
  | typeof ROBOT
  | typeof NOT_EXPORTED;

interface Range {
  minValue: number;
  maxValue: number;
}

type ThermostatTarget = [characteristic: HAPCharacteristicConstructor, property: ThermostatProperty];

interface HumidifierKindMapping {
  targetState: number;
  workingState: number;
  threshold: HAPCharacteristicConstructor;
  category: Categories;
}

type RobotControlLike = VacuumControlLike | LawnMowerControlLike;

interface RobotMapping {
  working: string;
  on: string[];
  off: string[];
}

export interface IrrigationZone {
  valve: ValveControlLike;
  service: Service;
}

export interface ZoneSettings {
  hidden(zoneId: string): boolean;
  setHidden(zoneId: string, hidden: boolean): void;
}

const PRESS_EVENTS: Record<string, number> = {
  [ButtonPress.Single]: Characteristic.ProgrammableSwitchEvent.SINGLE_PRESS,
  [ButtonPress.Double]: Characteristic.ProgrammableSwitchEvent.DOUBLE_PRESS,
  [ButtonPress.Long]: Characteristic.ProgrammableSwitchEvent.LONG_PRESS,
};

const AIR_QUALITY: Record<string, number> = {
  [AirQualityLevel.Excellent]: Characteristic.AirQuality.EXCELLENT,
  [AirQualityLevel.Good]: Characteristic.AirQuality.GOOD,
  [AirQualityLevel.Fair]: Characteristic.AirQuality.FAIR,
  [AirQualityLevel.Inferior]: Characteristic.AirQuality.INFERIOR,
  [AirQualityLevel.Poor]: Characteristic.AirQuality.POOR,
};

const COVER_SERVICES: Partial<Record<CoverKind, { serviceType: HAPServiceConstructor; category: Categories }>> = {
  [CoverKind.Door]: { serviceType: Service.Door, category: Categories.DOOR },
  [CoverKind.Window]: { serviceType: Service.Window, category: Categories.WINDOW },
};

const WINDOW_COVERING = { serviceType: Service.WindowCovering, category: Categories.WINDOW_COVERING };

const HOMEKIT_MODES: Partial<Record<ThermostatMode, number>> = {
  [ThermostatMode.Off]: Characteristic.TargetHeatingCoolingState.OFF,
  [ThermostatMode.Heat]: Characteristic.TargetHeatingCoolingState.HEAT,
  [ThermostatMode.Cool]: Characteristic.TargetHeatingCoolingState.COOL,
  [ThermostatMode.HeatCool]: Characteristic.TargetHeatingCoolingState.AUTO,
  [ThermostatMode.Auto]: Characteristic.TargetHeatingCoolingState.AUTO,
};

const TEMPERATURE_TARGETS: ThermostatTarget[] = [
  [Characteristic.TargetTemperature, ThermostatProperty.TargetTemperature],
  [Characteristic.HeatingThresholdTemperature, ThermostatProperty.TargetTemperatureLow],
  [Characteristic.CoolingThresholdTemperature, ThermostatProperty.TargetTemperatureHigh],
];

const TARGET_HUMIDITY: ThermostatTarget = [Characteristic.TargetRelativeHumidity, ThermostatProperty.TargetHumidity];

const THERMOSTAT_TARGETS = [...TEMPERATURE_TARGETS, TARGET_HUMIDITY];

const HUMIDIFIER_KINDS: Record<HumidifierKind, HumidifierKindMapping> = {
  [HumidifierKind.Humidifier]: {
    targetState: Characteristic.TargetHumidifierDehumidifierState.HUMIDIFIER,
    workingState: Characteristic.CurrentHumidifierDehumidifierState.HUMIDIFYING,
    threshold: Characteristic.RelativeHumidityHumidifierThreshold,
    category: Categories.AIR_HUMIDIFIER,
  },
  [HumidifierKind.Dehumidifier]: {
    targetState: Characteristic.TargetHumidifierDehumidifierState.DEHUMIDIFIER,
    workingState: Characteristic.CurrentHumidifierDehumidifierState.DEHUMIDIFYING,
    threshold: Characteristic.RelativeHumidityDehumidifierThreshold,
    category: Categories.AIR_DEHUMIDIFIER,
  },
};

const HUMIDIFIER_ACTIONS: Partial<Record<HumidifierAction, number>> = {
  [HumidifierAction.Off]: Characteristic.CurrentHumidifierDehumidifierState.INACTIVE,
  [HumidifierAction.Idle]: Characteristic.CurrentHumidifierDehumidifierState.IDLE,
  [HumidifierAction.Humidifying]: Characteristic.CurrentHumidifierDehumidifierState.HUMIDIFYING,
  [HumidifierAction.Drying]: Characteristic.CurrentHumidifierDehumidifierState.DEHUMIDIFYING,
};

const PURIFIER_STATES: Partial<Record<AirPurifierState, number>> = {
  [AirPurifierState.Inactive]: Characteristic.CurrentAirPurifierState.INACTIVE,
  [AirPurifierState.Idle]: Characteristic.CurrentAirPurifierState.IDLE,
  [AirPurifierState.Purifying]: Characteristic.CurrentAirPurifierState.PURIFYING_AIR,
};

const LOCK_STATES: Partial<Record<LockState, number>> = {
  [LockState.Secured]: Characteristic.LockCurrentState.SECURED,
  [LockState.Unsecured]: Characteristic.LockCurrentState.UNSECURED,
  [LockState.Jammed]: Characteristic.LockCurrentState.JAMMED,
};

const ROBOTS: Record<RobotControlLike['type'], RobotMapping> = {
  [SensorType.Vacuum]: { working: VacuumActivity.Cleaning, on: [VacuumCommand.Start], off: [VacuumCommand.Dock, VacuumCommand.Stop, VacuumCommand.Pause] },
  [SensorType.LawnMower]: { working: LawnMowerActivity.Mowing, on: [LawnMowerCommand.Start], off: [LawnMowerCommand.Dock, LawnMowerCommand.Pause] },
};

const SENSOR_SERVICES: Record<HomeKitSensorType, SensorService> = {
  [SensorType.Motion]: {
    serviceType: Service.MotionSensor,
    typeName: 'motion sensor',
    category: Categories.SENSOR,
    bindings: [
      {
        property: MotionProperty.Detected,
        characteristic: Characteristic.MotionDetected,
        defaultValue: false,
      },
    ],
  },
  [SensorType.Doorbell]: {
    serviceType: Service.Doorbell,
    typeName: 'doorbell',
    category: Categories.OTHER,
    bindings: [],
    trigger: {
      property: DoorbellProperty.Ring,
      characteristic: Characteristic.ProgrammableSwitchEvent,
      toEvent: (v) => (v === true ? Characteristic.ProgrammableSwitchEvent.SINGLE_PRESS : undefined),
    },
  },
  [SensorType.Button]: {
    serviceType: Service.StatelessProgrammableSwitch,
    typeName: 'button',
    category: Categories.PROGRAMMABLE_SWITCH,
    bindings: [
      {
        property: ButtonProperty.Index,
        characteristic: Characteristic.ServiceLabelIndex,
        defaultValue: 1,
        toHAP: (v) => (Number(v) || 0) + 1,
      },
    ],
    trigger: {
      property: ButtonProperty.Press,
      characteristic: Characteristic.ProgrammableSwitchEvent,
      toEvent: (v) => PRESS_EVENTS[String(v)],
    },
  },
  [SensorType.Access]: {
    serviceType: Service.ContactSensor,
    typeName: 'access reader',
    category: Categories.SENSOR,
    bindings: [
      {
        property: AccessProperty.Result,
        characteristic: Characteristic.ContactSensorState,
        defaultValue: '',
        toHAP: (v) => (v === AccessResult.Granted ? Characteristic.ContactSensorState.CONTACT_NOT_DETECTED : Characteristic.ContactSensorState.CONTACT_DETECTED),
      },
    ],
  },
  [SensorType.Contact]: {
    serviceType: Service.ContactSensor,
    typeName: 'contact sensor',
    category: Categories.SENSOR,
    bindings: [
      {
        property: ContactProperty.Detected,
        characteristic: Characteristic.ContactSensorState,
        defaultValue: false,
        toHAP: (v) => (v ? Characteristic.ContactSensorState.CONTACT_NOT_DETECTED : Characteristic.ContactSensorState.CONTACT_DETECTED),
      },
    ],
  },
  [SensorType.Siren]: {
    serviceType: Service.Switch,
    typeName: 'siren',
    category: Categories.SWITCH,
    bindings: [
      {
        property: SirenProperty.Active,
        characteristic: Characteristic.On,
        defaultValue: false,
        writable: true,
      },
    ],
  },
  [SensorType.Chime]: {
    serviceType: Service.Switch,
    typeName: 'chime',
    category: Categories.SWITCH,
    bindings: [
      {
        property: ChimeProperty.Active,
        characteristic: Characteristic.On,
        defaultValue: false,
        writable: true,
      },
    ],
  },
  [SensorType.Switch]: {
    serviceType: Service.Switch,
    typeName: 'switch',
    category: Categories.SWITCH,
    bindings: [
      {
        property: SwitchProperty.On,
        characteristic: Characteristic.On,
        defaultValue: false,
        writable: true,
      },
    ],
  },
  [SensorType.Outlet]: {
    serviceType: Service.Outlet,
    typeName: 'outlet',
    category: Categories.OUTLET,
    bindings: [
      {
        property: OutletProperty.On,
        characteristic: Characteristic.On,
        defaultValue: false,
        writable: true,
      },
      {
        property: OutletProperty.InUse,
        characteristic: Characteristic.OutletInUse,
        defaultValue: false,
        capability: OutletCapability.InUse,
      },
    ],
  },
  [SensorType.Fan]: {
    serviceType: Service.Fanv2,
    typeName: 'fan',
    category: Categories.FAN,
    bindings: [
      {
        property: FanProperty.On,
        characteristic: Characteristic.Active,
        defaultValue: false,
        toHAP: (v) => (v ? Characteristic.Active.ACTIVE : Characteristic.Active.INACTIVE),
        fromHAP: (v) => v === Characteristic.Active.ACTIVE,
        writable: true,
      },
      {
        property: FanProperty.Speed,
        characteristic: Characteristic.RotationSpeed,
        defaultValue: 100,
        writable: true,
        capability: FanCapability.Speed,
      },
      {
        property: FanProperty.Direction,
        characteristic: Characteristic.RotationDirection,
        defaultValue: FanDirection.Forward,
        toHAP: (v) => (v === FanDirection.Reverse ? Characteristic.RotationDirection.COUNTER_CLOCKWISE : Characteristic.RotationDirection.CLOCKWISE),
        fromHAP: (v) => (v === Characteristic.RotationDirection.COUNTER_CLOCKWISE ? FanDirection.Reverse : FanDirection.Forward),
        writable: true,
        capability: FanCapability.Direction,
      },
      {
        property: FanProperty.Oscillating,
        characteristic: Characteristic.SwingMode,
        defaultValue: false,
        toHAP: (v) => (v ? Characteristic.SwingMode.SWING_ENABLED : Characteristic.SwingMode.SWING_DISABLED),
        fromHAP: (v) => v === Characteristic.SwingMode.SWING_ENABLED,
        writable: true,
        capability: FanCapability.Oscillation,
      },
    ],
  },
  // the scene resets active once it ran, so the switch turns itself off
  [SensorType.Scene]: {
    serviceType: Service.Switch,
    typeName: 'scene',
    category: Categories.SWITCH,
    bindings: [
      {
        property: SceneProperty.Active,
        characteristic: Characteristic.On,
        defaultValue: false,
        writable: true,
      },
    ],
  },
  [SensorType.SecuritySystem]: {
    serviceType: Service.SecuritySystem,
    typeName: 'security system',
    category: Categories.SECURITY_SYSTEM,
    bindings: [
      {
        property: SecuritySystemProperty.CurrentState,
        characteristic: Characteristic.SecuritySystemCurrentState,
        defaultValue: SecuritySystemState.Disarmed,
      },
      {
        property: SecuritySystemProperty.TargetState,
        characteristic: Characteristic.SecuritySystemTargetState,
        defaultValue: SecuritySystemState.Disarmed,
        writable: true,
      },
    ],
  },
  [SensorType.Occupancy]: {
    serviceType: Service.OccupancySensor,
    typeName: 'occupancy sensor',
    category: Categories.SENSOR,
    bindings: [
      {
        property: OccupancyProperty.Detected,
        characteristic: Characteristic.OccupancyDetected,
        defaultValue: false,
        toHAP: (v) => (v ? Characteristic.OccupancyDetected.OCCUPANCY_DETECTED : Characteristic.OccupancyDetected.OCCUPANCY_NOT_DETECTED),
      },
    ],
  },
  [SensorType.Presence]: {
    serviceType: Service.OccupancySensor,
    typeName: 'presence sensor',
    category: Categories.SENSOR,
    bindings: [
      {
        property: PresenceProperty.Detected,
        characteristic: Characteristic.OccupancyDetected,
        defaultValue: false,
        toHAP: (v) => (v ? Characteristic.OccupancyDetected.OCCUPANCY_DETECTED : Characteristic.OccupancyDetected.OCCUPANCY_NOT_DETECTED),
      },
    ],
  },
  [SensorType.Smoke]: {
    serviceType: Service.SmokeSensor,
    typeName: 'smoke sensor',
    category: Categories.SENSOR,
    bindings: [
      {
        property: SmokeProperty.Detected,
        characteristic: Characteristic.SmokeDetected,
        defaultValue: false,
        toHAP: (v) => (v ? Characteristic.SmokeDetected.SMOKE_DETECTED : Characteristic.SmokeDetected.SMOKE_NOT_DETECTED),
      },
    ],
  },
  [SensorType.Leak]: {
    serviceType: Service.LeakSensor,
    typeName: 'leak sensor',
    category: Categories.SENSOR,
    bindings: [
      {
        property: LeakProperty.Detected,
        characteristic: Characteristic.LeakDetected,
        defaultValue: false,
        toHAP: (v) => (v ? Characteristic.LeakDetected.LEAK_DETECTED : Characteristic.LeakDetected.LEAK_NOT_DETECTED),
      },
    ],
  },
  [SensorType.Temperature]: {
    serviceType: Service.TemperatureSensor,
    typeName: 'temperature sensor',
    category: Categories.SENSOR,
    bindings: [
      {
        property: TemperatureProperty.Current,
        characteristic: Characteristic.CurrentTemperature,
        defaultValue: 0,
        props: { minValue: -100, maxValue: 150 },
      },
    ],
  },
  [SensorType.Humidity]: {
    serviceType: Service.HumiditySensor,
    typeName: 'humidity sensor',
    category: Categories.SENSOR,
    bindings: [
      {
        property: HumidityProperty.Current,
        characteristic: Characteristic.CurrentRelativeHumidity,
        defaultValue: 0,
      },
    ],
  },
  [SensorType.Lock]: {
    serviceType: Service.LockMechanism,
    typeName: 'lock',
    category: Categories.DOOR_LOCK,
    bindings: [
      {
        property: LockProperty.CurrentState,
        characteristic: Characteristic.LockCurrentState,
        defaultValue: LockState.Unknown,
        toHAP: (v) => LOCK_STATES[v as LockState] ?? Characteristic.LockCurrentState.UNKNOWN,
      },
      {
        property: LockProperty.TargetState,
        characteristic: Characteristic.LockTargetState,
        defaultValue: LockState.Secured,
        toHAP: (v) => (v === LockState.Secured ? Characteristic.LockTargetState.SECURED : Characteristic.LockTargetState.UNSECURED),
        fromHAP: (v) => (v === Characteristic.LockTargetState.SECURED ? LockState.Secured : LockState.Unsecured),
        writable: true,
      },
    ],
  },
  [SensorType.GlassBreak]: {
    serviceType: Service.ContactSensor,
    typeName: 'glass break sensor',
    category: Categories.SENSOR,
    bindings: [
      {
        property: GlassBreakProperty.Detected,
        characteristic: Characteristic.ContactSensorState,
        defaultValue: false,
        toHAP: (v) => (v ? Characteristic.ContactSensorState.CONTACT_NOT_DETECTED : Characteristic.ContactSensorState.CONTACT_DETECTED),
      },
    ],
  },
  [SensorType.AirQuality]: {
    serviceType: Service.AirQualitySensor,
    typeName: 'air quality sensor',
    category: Categories.SENSOR,
    bindings: [
      {
        property: AirQualityProperty.Level,
        characteristic: Characteristic.AirQuality,
        defaultValue: '',
        toHAP: (v) => AIR_QUALITY[String(v)] ?? Characteristic.AirQuality.UNKNOWN,
      },
      { property: AirQualityProperty.Pm25, characteristic: Characteristic.PM2_5Density, defaultValue: 0, capability: AirQualityCapability.Pm25 },
      { property: AirQualityProperty.Pm10, characteristic: Characteristic.PM10Density, defaultValue: 0, capability: AirQualityCapability.Pm10 },
      { property: AirQualityProperty.Voc, characteristic: Characteristic.VOCDensity, defaultValue: 0, capability: AirQualityCapability.Voc },
      { property: AirQualityProperty.No2, characteristic: Characteristic.NitrogenDioxideDensity, defaultValue: 0, capability: AirQualityCapability.No2 },
    ],
  },
  [SensorType.CarbonMonoxide]: {
    serviceType: Service.CarbonMonoxideSensor,
    typeName: 'carbon monoxide sensor',
    category: Categories.SENSOR,
    bindings: [
      {
        property: CarbonMonoxideProperty.Detected,
        characteristic: Characteristic.CarbonMonoxideDetected,
        defaultValue: false,
        toHAP: (v) => (v ? Characteristic.CarbonMonoxideDetected.CO_LEVELS_ABNORMAL : Characteristic.CarbonMonoxideDetected.CO_LEVELS_NORMAL),
      },
    ],
  },
  [SensorType.CarbonDioxide]: {
    serviceType: Service.CarbonDioxideSensor,
    typeName: 'carbon dioxide sensor',
    category: Categories.SENSOR,
    bindings: [
      {
        property: CarbonDioxideProperty.Current,
        characteristic: Characteristic.CarbonDioxideLevel,
        defaultValue: 0,
        props: { minValue: 0, maxValue: 100000 },
      },
      {
        property: CarbonDioxideProperty.Current,
        characteristic: Characteristic.CarbonDioxideDetected,
        defaultValue: Characteristic.CarbonDioxideDetected.CO2_LEVELS_NORMAL,
        toHAP: (v) => (Number(v) >= 1500 ? Characteristic.CarbonDioxideDetected.CO2_LEVELS_ABNORMAL : Characteristic.CarbonDioxideDetected.CO2_LEVELS_NORMAL),
      },
    ],
  },
  [SensorType.Illuminance]: {
    serviceType: Service.LightSensor,
    typeName: 'light sensor',
    category: Categories.SENSOR,
    bindings: [
      {
        property: IlluminanceProperty.Current,
        characteristic: Characteristic.CurrentAmbientLightLevel,
        defaultValue: 0.0001,
      },
    ],
  },
  // HAP has no vibration service, a motion sensor is the convention
  [SensorType.Vibration]: {
    serviceType: Service.MotionSensor,
    typeName: 'vibration sensor',
    category: Categories.SENSOR,
    bindings: [
      {
        property: VibrationProperty.Detected,
        characteristic: Characteristic.MotionDetected,
        defaultValue: false,
      },
    ],
  },
  // GarageState values match the HAP door states 1:1
  [SensorType.Garage]: {
    serviceType: Service.GarageDoorOpener,
    typeName: 'garage door',
    category: Categories.GARAGE_DOOR_OPENER,
    bindings: [
      {
        property: GarageProperty.CurrentState,
        characteristic: Characteristic.CurrentDoorState,
        defaultValue: GarageState.Closed,
      },
      {
        property: GarageProperty.TargetState,
        characteristic: Characteristic.TargetDoorState,
        defaultValue: GarageState.Closed,
        writable: true,
      },
      {
        property: GarageProperty.ObstructionDetected,
        characteristic: Characteristic.ObstructionDetected,
        defaultValue: false,
      },
    ],
  },
  [SensorType.Light]: LIGHT,
  [SensorType.Display]: DISPLAY,
  [SensorType.Cover]: COVER,
  [SensorType.Thermostat]: THERMOSTAT,
  [SensorType.Valve]: VALVE,
  [SensorType.Humidifier]: HUMIDIFIER,
  [SensorType.AirPurifier]: AIR_PURIFIER,
  [SensorType.WaterHeater]: WATER_HEATER,
  [SensorType.Vacuum]: ROBOT,
  [SensorType.LawnMower]: ROBOT,
  [SensorType.MediaPlayer]: NOT_EXPORTED, // a TV is an accessory of its own, outside the bridge
  [SensorType.Battery]: BATTERY,
};

const lastModes = new Map<string, WaterHeaterMode>();

export interface SensorServiceBinding {
  services: Service[];
  dispose: () => void;
}

export function isBridgeable(sensor: SensorLike): boolean {
  const spec = serviceSpec(sensor);
  // a display shows up as its presets, without them there is nothing to switch
  return spec === DISPLAY ? displayPresets(sensor).length > 0 : spec !== NOT_EXPORTED;
}

export function sensorCategory(sensor: SensorLike): Categories {
  const spec = serviceSpec(sensor);
  if (spec === LIGHT) return Categories.LIGHTBULB;
  if (spec === DISPLAY || spec === ROBOT) return Categories.SWITCH;
  if (isCoverControl(sensor)) return coverService(sensor).category;
  if (isValveControl(sensor)) return isIrrigation(sensor) ? Categories.SPRINKLER : Categories.FAUCET;
  if (spec === THERMOSTAT) return Categories.THERMOSTAT;
  if (isHumidifierControl(sensor)) return humidifierKind(sensor).category;
  if (spec === AIR_PURIFIER) return Categories.AIR_PURIFIER;
  if (spec === WATER_HEATER) return Categories.AIR_HEATER;
  return typeof spec === 'object' ? spec.category : Categories.OTHER;
}

export function addSensorServices(
  accessory: Accessory,
  sensor: SensorLike,
  name: string,
  subtype: string | undefined,
  logger: LoggerService,
  relayout: () => void,
  unitSystem: UnitSystem,
): SensorServiceBinding | undefined {
  const binding = bindSensorServices(accessory, sensor, name, subtype, logger, relayout, unitSystem);
  if (!binding) {
    return undefined;
  }
  const reachability = followReachability(sensor, () => binding.services);
  return {
    services: binding.services,
    dispose: () => {
      reachability.dispose();
      binding.dispose();
    },
  };
}

export function displayUnits(unitSystem: UnitSystem): number {
  return unitSystem === UnitSystem.Imperial ? Characteristic.TemperatureDisplayUnits.FAHRENHEIT : Characteristic.TemperatureDisplayUnits.CELSIUS;
}

export function isIrrigation(sensor: ValveControlLike): boolean {
  return sensor.getValue(ValveProperty.Kind) === ValveKind.Irrigation;
}

export function propertySpec(type: string, specs: Readonly<Record<string, SensorPropertySpec>>, property: string): SensorPropertySpec | undefined {
  // the host sends only the specs a device narrows
  return specs[property] ?? sensorMeta(type)?.properties[property];
}

export function bindIrrigationSystem(accessory: Accessory, zones: IrrigationZone[], name: string, settings: ZoneSettings, logger: LoggerService): SensorServiceBinding {
  const service = accessory.addService(Service.IrrigationSystem, name);
  const active = service.getCharacteristic(Characteristic.Active);
  const inUse = service.getCharacteristic(Characteristic.InUse);
  const valves = zones.map(({ valve }) => valve);
  service.getCharacteristic(Characteristic.ProgramMode).updateValue(Characteristic.ProgramMode.NO_PROGRAM_SCHEDULED);

  for (const zone of zones) {
    const configured = zone.service.getCharacteristic(Characteristic.IsConfigured);
    configured.updateValue(settings.hidden(zone.valve.id) ? Characteristic.IsConfigured.NOT_CONFIGURED : Characteristic.IsConfigured.CONFIGURED);
    configured.onSet((value: CharacteristicValue) => {
      settings.setHidden(zone.valve.id, value === Characteristic.IsConfigured.NOT_CONFIGURED);
    });
    service.addLinkedService(zone.service);
  }
  positionZones(zones);

  const show = (): void => {
    active.updateValue(valves.some(isValveOpen) ? Characteristic.Active.ACTIVE : Characteristic.Active.INACTIVE);
    inUse.updateValue(valves.some(isValveInUse) ? Characteristic.InUse.IN_USE : Characteristic.InUse.NOT_IN_USE);

    const timed = valves.filter((valve) => valve.hasCapability(ValveCapability.Duration));
    if (!timed.length) return;
    const remaining = service.getCharacteristic(Characteristic.RemainingDuration);
    remaining.updateValue(clampToProps(remaining, Math.max(...timed.map((valve) => valve.getValue(ValveProperty.Remaining) ?? 0))));
  };

  // turning the system off stops every zone, turning it on leaves the zones to Home
  active
    .onSet(async (value: CharacteristicValue) => {
      if (value === Characteristic.Active.ACTIVE) {
        // hap stores the written value after this returns
        setTimeout(show, 0);
        return;
      }
      await Promise.all(
        valves
          .filter((valve) => valve.getValue(ValveProperty.TargetState) !== ValveState.Closed)
          .map(async (valve) => {
            await writeSensor(logger, valve, ValveProperty.TargetState, ValveState.Closed);
          }),
      );
    })
    .on('change', (change) => {
      if (change.oldValue !== change.newValue) {
        logger.debug(`irrigation system ${name} changed to`, change.newValue);
      }
    });

  show();

  const subscriptions = valves.flatMap((valve) => [valve.onPropertyChanged.subscribe(show), valve.onCapabilitiesChanged.subscribe(show)]);

  return {
    services: [service],
    dispose: () => {
      subscriptions.forEach((sub) => sub.dispose());
      service.removeAllListeners();
    },
  };
}

function bindSensorServices(
  accessory: Accessory,
  sensor: SensorLike,
  name: string,
  subtype: string | undefined,
  logger: LoggerService,
  relayout: () => void,
  unitSystem: UnitSystem,
): SensorServiceBinding | undefined {
  if (isLightControl(sensor)) {
    return bindLightService(accessory, sensor, name, subtype, logger);
  }
  if (isBatteryInfo(sensor)) {
    return bindBatteryService(accessory, sensor, name, subtype, logger);
  }
  if (isCoverControl(sensor)) {
    return bindCoverService(accessory, sensor, name, subtype, logger, relayout);
  }
  if (isThermostatControl(sensor)) {
    return bindThermostatService(accessory, sensor, name, subtype, logger, unitSystem);
  }
  if (isValveControl(sensor)) {
    return bindValveService(accessory, sensor, name, subtype, logger, relayout);
  }
  if (isHumidifierControl(sensor)) {
    return bindHumidifierService(accessory, sensor, name, subtype, logger, relayout);
  }
  if (isAirPurifierControl(sensor)) {
    return bindAirPurifierService(accessory, sensor, name, subtype, logger, relayout);
  }
  if (isWaterHeaterControl(sensor)) {
    return bindWaterHeaterService(accessory, sensor, name, subtype, logger, unitSystem);
  }
  if (isVacuumControl(sensor) || isLawnMowerControl(sensor)) {
    return bindRobotService(accessory, sensor, name, subtype, logger);
  }

  const spec = serviceSpec(sensor);
  if (spec === DISPLAY) {
    return bindDisplayServices(accessory, sensor, name, subtype, logger, relayout);
  }
  return typeof spec === 'object' ? bindConfiguredService(accessory, sensor, name, subtype, spec, logger) : undefined;
}

function serviceSpec(sensor: SensorLike): SensorService {
  // a newer camera.ui can hand out a type this version does not know
  return SENSOR_SERVICES[sensor.type as HomeKitSensorType] ?? NOT_EXPORTED;
}

function bindConfiguredService(
  accessory: Accessory,
  sensor: SensorLike,
  name: string,
  subtype: string | undefined,
  config: SensorServiceConfig,
  logger: LoggerService,
): SensorServiceBinding {
  const service = accessory.addService(config.serviceType, name, subtype);
  const subscriptions: Disposable[] = [];
  const narrowable: { binding: PropertyBinding; char: Characteristic; base: CommandProps }[] = [];
  const bound = new Set<PropertyBinding>();
  const offered = (binding: PropertyBinding, capabilities: readonly string[]) => !binding.capability || capabilities.includes(binding.capability);

  const bind = (binding: PropertyBinding): void => {
    bound.add(binding);
    const char = service.getCharacteristic(binding.characteristic);

    if (binding.props) {
      char.setProps(binding.props);
    }

    if (binding.writable && !binding.toHAP) {
      const base = commandProps(char);
      narrowable.push({ binding, char, base });
      narrowProps(char, base, sensor.propertySpecs[binding.property]);
    }

    if (binding.writable) {
      char.onSet(async (value: CharacteristicValue) => {
        await writeSensor(logger, sensor, binding.property, binding.fromHAP ? binding.fromHAP(value) : value);
      });
    }

    char.on('change', (change) => {
      if (change.oldValue !== change.newValue) {
        logger.debug(`${config.typeName} ${name} ${binding.property} changed to`, change.newValue);
      }
    });

    char.updateValue(toCharacteristicValue(char, binding, sensor.getValue(binding.property) ?? binding.defaultValue));
  };

  config.bindings.filter((binding) => offered(binding, sensor.capabilities)).forEach(bind);

  const trigger = config.trigger;
  const triggerChar = trigger && service.getCharacteristic(trigger.characteristic);
  const triggerBase = triggerChar && commandProps(triggerChar);
  if (trigger && triggerChar && triggerBase) narrowEvents(triggerChar, triggerBase, trigger, sensor.propertySpecs[trigger.property]);

  subscriptions.push(
    sensor.onPropertyChanged.subscribe(({ property, value }) => {
      const event = property === trigger?.property ? trigger.toEvent(value) : undefined;
      if (triggerChar && event !== undefined) {
        logger.debug(`${config.typeName} ${name} triggered`);
        triggerChar.updateValue(event);
        return;
      }

      for (const binding of bound) {
        if (property === binding.property) {
          const char = service.getCharacteristic(binding.characteristic);
          char.updateValue(toCharacteristicValue(char, binding, value));
        }
      }
    }),

    sensor.onCapabilitiesChanged.subscribe((capabilities) => {
      config.bindings.filter((binding) => !bound.has(binding) && offered(binding, capabilities)).forEach(bind);
    }),

    sensor.onPropertySpecsChanged.subscribe((specs) => {
      for (const { binding, char, base } of narrowable) narrowProps(char, base, specs[binding.property]);
      if (trigger && triggerChar && triggerBase) narrowEvents(triggerChar, triggerBase, trigger, specs[trigger.property]);
    }),
  );

  return {
    services: [service],
    dispose: () => {
      subscriptions.forEach((sub) => sub.dispose());
      service.removeAllListeners();
    },
  };
}

function toCharacteristicValue(char: Characteristic, binding: PropertyBinding, value: unknown): CharacteristicValue {
  const hapValue = binding.toHAP ? binding.toHAP(value) : (value as CharacteristicValue);
  if (typeof hapValue !== 'number') return hapValue;
  if (!Number.isFinite(hapValue)) return typeof char.value === 'number' ? char.value : binding.defaultValue;

  return clampToProps(char, hapValue);
}

function clampToProps(char: Characteristic, value: number): number {
  return Math.min(char.props.maxValue ?? Infinity, Math.max(char.props.minValue ?? -Infinity, value));
}

function commandProps(char: Characteristic): CommandProps {
  const { minValue, maxValue, minStep, validValues } = char.props;
  return { minValue, maxValue, minStep, validValues };
}

function narrowProps(char: Characteristic, base: CommandProps, spec: SensorPropertySpec | undefined): void {
  const values = spec?.values && Object.values(spec.values).filter((value): value is number => typeof value === 'number');
  char.setProps({
    minValue: spec?.min ?? base.minValue ?? null,
    maxValue: spec?.max ?? base.maxValue ?? null,
    minStep: spec?.step ?? base.minStep ?? null,
    validValues: values?.length ? values : (base.validValues ?? null),
  });
}

function narrowEvents(char: Characteristic, base: CommandProps, trigger: TriggerBinding, spec: SensorPropertySpec | undefined): void {
  // a button names the presses it offers, HomeKit then lists only those for automations
  const events = spec?.values && Object.values(spec.values).flatMap((value) => trigger.toEvent(value) ?? []);
  char.setProps({ validValues: events?.length ? events : (base.validValues ?? null) });
}

function displayPresets(sensor: SensorLike): SensorPropertyChoice[] {
  return sensor.hasCapability(DisplayCapability.Presets) ? [...(sensor.propertySpecs[DisplayProperty.Preset]?.choices ?? [])] : [];
}

function bindDisplayServices(
  accessory: Accessory,
  sensor: SensorLike,
  name: string,
  subtype: string | undefined,
  logger: LoggerService,
  relayout: () => void,
): SensorServiceBinding {
  const presets = displayPresets(sensor);
  const services = presets.map((preset) => {
    const service = accessory.addService(Service.Switch, generateValidAccessoryName(`${name} ${preset.label}`), `${subtype ?? sensor.id}:${preset.value}`);
    service
      .getCharacteristic(Characteristic.On)
      .onSet(async (on: CharacteristicValue) => {
        // an empty message clears the preset too
        await writeSensor(logger, sensor, on ? DisplayProperty.Preset : DisplayProperty.Message, on ? preset.value : '');
      })
      .on('change', (change) => {
        if (change.oldValue !== change.newValue) {
          logger.debug(`Display ${name} preset ${preset.label} changed to`, change.newValue);
        }
      });
    return { service, value: preset.value };
  });

  const update = (current: unknown): void => {
    for (const { service, value } of services) service.getCharacteristic(Characteristic.On).updateValue(current === value);
  };
  update(sensor.getValue(DisplayProperty.Preset));

  const layout = JSON.stringify(presets);
  const subscriptions = [
    sensor.onPropertyChanged.subscribe(({ property, value }) => {
      if (property === (DisplayProperty.Preset as string)) update(value);
    }),
    // the device can change its presets while it runs, every preset is a service of its own
    sensor.onPropertySpecsChanged.subscribe(() => {
      if (JSON.stringify(displayPresets(sensor)) !== layout) relayout();
    }),
    sensor.onCapabilitiesChanged.subscribe(() => {
      if (JSON.stringify(displayPresets(sensor)) !== layout) relayout();
    }),
  ];

  return {
    services: services.map(({ service }) => service),
    dispose: () => {
      subscriptions.forEach((sub) => sub.dispose());
      services.forEach(({ service }) => service.removeAllListeners());
    },
  };
}

function bindBatteryService(accessory: Accessory, sensor: BatteryInfoLike, name: string, subtype: string | undefined, logger: LoggerService): SensorServiceBinding {
  const service = accessory.addService(Service.Battery, name, subtype);
  const subscription = bindBatteryCharacteristics(service, sensor, logger);
  return {
    services: [service],
    dispose: () => {
      subscription.dispose();
      service.removeAllListeners();
    },
  };
}

function bindLightService(accessory: Accessory, sensor: LightControlLike, displayName: string, subtype: string | undefined, logger: LoggerService): SensorServiceBinding {
  const service = accessory.addService(Service.Lightbulb, displayName, subtype);
  const subscriptions: Disposable[] = [];
  let brightnessBase: CommandProps | undefined;
  let colorWrite: { color: Partial<LightColor>; done: Promise<void> } | undefined;

  const addBrightnessCharacteristic = (): void => {
    if (service.testCharacteristic(Characteristic.Brightness)) {
      return;
    }

    logger.debug(`Adding brightness characteristic to light: ${displayName}`);
    service.addCharacteristic(Characteristic.Brightness);
    const char = service.getCharacteristic(Characteristic.Brightness);
    brightnessBase = commandProps(char);
    narrowProps(char, brightnessBase, sensor.propertySpecs[LightProperty.Brightness]);

    service
      .getCharacteristic(Characteristic.Brightness)
      .onSet(async (value: CharacteristicValue) => {
        await writeSensor(logger, sensor, LightProperty.Brightness, value);
      })
      .on('change', (change) => {
        if (change.oldValue !== change.newValue) {
          logger.debug(`Light ${displayName} brightness changed to`, change.newValue);
        }
      });

    const brightness = sensor.getValue(LightProperty.Brightness) ?? 100;
    service.getCharacteristic(Characteristic.Brightness).updateValue(brightness as CharacteristicValue);
  };

  const addColorTemperatureCharacteristic = (): void => {
    if (service.testCharacteristic(Characteristic.ColorTemperature)) {
      return;
    }

    logger.debug(`Adding color temperature characteristic to light: ${displayName}`);
    const char = service.addCharacteristic(Characteristic.ColorTemperature).onSet(async (value: CharacteristicValue) => {
      await writeSensor(logger, sensor, LightProperty.ColorTemperature, toKelvin(Number(value), sensor.propertySpecs[LightProperty.ColorTemperature]));
    });
    setMiredRange(char, sensor.propertySpecs[LightProperty.ColorTemperature], sensor.getValue(LightProperty.ColorTemperature) ?? 2700);
    showColor();
  };

  const addColorCharacteristics = (): void => {
    if (service.testCharacteristic(Characteristic.Hue)) {
      return;
    }

    logger.debug(`Adding color characteristics to light: ${displayName}`);
    service.addCharacteristic(Characteristic.Hue).onSet((value: CharacteristicValue) => writeColor({ hue: Number(value) }));
    service.addCharacteristic(Characteristic.Saturation).onSet((value: CharacteristicValue) => writeColor({ saturation: Number(value) }));
    showColor();
  };

  const writeColor = (part: Partial<LightColor>): Promise<void> => {
    if (colorWrite) {
      Object.assign(colorWrite.color, part);
      return colorWrite.done;
    }

    const color = { ...part };
    const done = new Promise<void>((resolve) => setTimeout(resolve, COLOR_WRITE_WINDOW)).then(async () => {
      colorWrite = undefined;
      await writeSensor(logger, sensor, LightProperty.Color, { hue: 0, saturation: 0, ...sensor.getValue(LightProperty.Color), ...color });
    });
    colorWrite = { color, done };
    return done;
  };

  const showColor = (): void => {
    const temperature = service.testCharacteristic(Characteristic.ColorTemperature) ? service.getCharacteristic(Characteristic.ColorTemperature) : undefined;
    const mired = temperature && toMired(sensor.getValue(LightProperty.ColorTemperature) ?? 2700, temperature.props);
    if (temperature && mired) temperature.updateValue(mired);

    if (!service.testCharacteristic(Characteristic.Hue)) return;
    // in white mode the Home app colors the tile from hue and saturation
    const white = mired && sensor.getValue(LightProperty.ColorMode) !== LightColorMode.Color;
    const color = white ? ColorUtils.colorTemperatureToHueAndSaturation(mired) : (sensor.getValue(LightProperty.Color) ?? { hue: 0, saturation: 0 });
    service.getCharacteristic(Characteristic.Hue).updateValue(color.hue);
    service.getCharacteristic(Characteristic.Saturation).updateValue(color.saturation);
  };

  service
    .getCharacteristic(Characteristic.On)
    .onSet(async (value: CharacteristicValue) => {
      await writeSensor(logger, sensor, LightProperty.On, value);
    })
    .on('change', (change) => {
      if (change.oldValue !== change.newValue) {
        logger.debug(`Light ${displayName} changed to`, change.newValue);
      }
    });

  service.getCharacteristic(Characteristic.On).updateValue((sensor.getValue(LightProperty.On) ?? false) as CharacteristicValue);

  const addCapabilities = (capabilities: readonly string[]): void => {
    if (capabilities.includes(LightCapability.Brightness)) addBrightnessCharacteristic();
    if (capabilities.includes(LightCapability.ColorTemperature)) addColorTemperatureCharacteristic();
    if (capabilities.includes(LightCapability.Color)) addColorCharacteristics();
  };

  addCapabilities(sensor.capabilities);

  subscriptions.push(
    sensor.onPropertyChanged.subscribe(({ property, value }) => {
      if (property === LightProperty.On) {
        service.getCharacteristic(Characteristic.On).updateValue(value as CharacteristicValue);
      } else if (property === LightProperty.Brightness && sensor.hasCapability(LightCapability.Brightness)) {
        service.getCharacteristic(Characteristic.Brightness).updateValue(value as CharacteristicValue);
      } else if (property === LightProperty.ColorTemperature || property === LightProperty.Color || property === LightProperty.ColorMode) {
        showColor();
      }
    }),

    sensor.onCapabilitiesChanged.subscribe(addCapabilities),

    sensor.onPropertySpecsChanged.subscribe((specs) => {
      if (brightnessBase) narrowProps(service.getCharacteristic(Characteristic.Brightness), brightnessBase, specs[LightProperty.Brightness]);
      if (service.testCharacteristic(Characteristic.ColorTemperature)) {
        const char = service.getCharacteristic(Characteristic.ColorTemperature);
        setMiredRange(char, specs[LightProperty.ColorTemperature], sensor.getValue(LightProperty.ColorTemperature) ?? 2700);
        showColor();
      }
    }),
  );

  return {
    services: [service],
    dispose: () => {
      subscriptions.forEach((sub) => sub.dispose());
      service.removeAllListeners();
    },
  };
}

function setMiredRange(char: Characteristic, spec: SensorPropertySpec | undefined, kelvin: number): void {
  const range = {
    minValue: spec?.max ? clampMired(1_000_000 / spec.max) : MIRED_MIN,
    maxValue: spec?.min ? clampMired(1_000_000 / spec.min) : MIRED_MAX,
  };
  setRange(char, range, toMired(kelvin, range));
}

function narrowRange(char: Characteristic, spec: SensorPropertySpec | undefined, value: unknown): void {
  if (spec?.step) char.setProps({ minStep: spec.step });
  if (spec?.min !== undefined && spec.max !== undefined) setRange(char, { minValue: spec.min, maxValue: spec.max }, Number(value ?? spec.min));
}

function setRange(char: Characteristic, range: Range, value: number): void {
  // setProps clamps a value outside the new range with a warning, so the value moves first
  char.setProps({ minValue: Math.min(char.props.minValue ?? range.minValue, range.minValue), maxValue: Math.max(char.props.maxValue ?? range.maxValue, range.maxValue) });
  char.updateValue(Math.min(range.maxValue, Math.max(range.minValue, value)));
  char.setProps(range);
}

function clampMired(mired: number): number {
  return Math.min(MIRED_MAX, Math.max(MIRED_MIN, Math.round(mired)));
}

function toMired(kelvin: number, range: Pick<CharacteristicProps, 'minValue' | 'maxValue'>): number {
  return Math.min(range.maxValue ?? MIRED_MAX, Math.max(range.minValue ?? MIRED_MIN, Math.round(1_000_000 / kelvin)));
}

function toKelvin(mired: number, spec: SensorPropertySpec | undefined): number {
  // rounding the mired back can land a kelvin outside the light's range
  return Math.min(spec?.max ?? Infinity, Math.max(spec?.min ?? 0, Math.round(1_000_000 / mired)));
}

function coverService(sensor: CoverControlLike): { serviceType: HAPServiceConstructor; category: Categories } {
  const kind = sensor.getValue(CoverProperty.Kind);
  return (kind && COVER_SERVICES[kind]) ?? WINDOW_COVERING;
}

function bindCoverService(
  accessory: Accessory,
  sensor: CoverControlLike,
  name: string,
  subtype: string | undefined,
  logger: LoggerService,
  relayout: () => void,
): SensorServiceBinding {
  const { serviceType } = coverService(sensor);
  const service = accessory.addService(serviceType, name, subtype);
  const current = service.getCharacteristic(Characteristic.CurrentPosition);
  const target = service.getCharacteristic(Characteristic.TargetPosition);
  const positionState = service.getCharacteristic(Characteristic.PositionState);
  const obstruction = service.getCharacteristic(Characteristic.ObstructionDetected);
  const tilts = serviceType === Service.WindowCovering;
  const positioned = () => sensor.hasCapability(CoverCapability.Position);

  const show = (): void => {
    const state = sensor.getValue(CoverProperty.CurrentState);
    current.updateValue(positioned() ? (sensor.getValue(CoverProperty.CurrentPosition) ?? 0) : stateAsPosition(state));
    target.updateValue(positioned() ? (sensor.getValue(CoverProperty.TargetPosition) ?? 0) : sensor.getValue(CoverProperty.TargetState) === CoverState.Open ? 100 : 0);
    positionState.updateValue(
      state === CoverState.Opening
        ? Characteristic.PositionState.INCREASING
        : state === CoverState.Closing
          ? Characteristic.PositionState.DECREASING
          : Characteristic.PositionState.STOPPED,
    );
    obstruction.updateValue(sensor.getValue(CoverProperty.ObstructionDetected) ?? false);
    if (service.testCharacteristic(Characteristic.TargetHorizontalTiltAngle)) {
      service.getCharacteristic(Characteristic.CurrentHorizontalTiltAngle).updateValue(tiltAngle(sensor.getValue(CoverProperty.CurrentTilt) ?? 0));
      service.getCharacteristic(Characteristic.TargetHorizontalTiltAngle).updateValue(tiltAngle(sensor.getValue(CoverProperty.TargetTilt) ?? 0));
    }
  };

  const offer = (capabilities: readonly string[]): void => {
    // without a position Home offers only open and closed
    target.setProps({ minStep: capabilities.includes(CoverCapability.Position) ? 1 : 100 });

    if (tilts && capabilities.includes(CoverCapability.Tilt) && !service.testCharacteristic(Characteristic.TargetHorizontalTiltAngle)) {
      service.addCharacteristic(Characteristic.CurrentHorizontalTiltAngle);
      service.addCharacteristic(Characteristic.TargetHorizontalTiltAngle).onSet(async (angle: CharacteristicValue) => {
        await writeSensor(logger, sensor, CoverProperty.TargetTilt, Math.round(((Number(angle) + 90) / 180) * 100));
      });
    }

    if (capabilities.includes(CoverCapability.Stop) && !service.testCharacteristic(Characteristic.HoldPosition)) {
      service.addCharacteristic(Characteristic.HoldPosition).onSet(async (hold: CharacteristicValue) => {
        if (hold) await writeSensor(logger, sensor, CoverProperty.Stop, true);
      });
    }

    show();
  };

  target
    .onSet(async (position: CharacteristicValue) => {
      if (positioned()) {
        await writeSensor(logger, sensor, CoverProperty.TargetPosition, position);
      } else {
        await writeSensor(logger, sensor, CoverProperty.TargetState, Number(position) >= 50 ? CoverState.Open : CoverState.Closed);
      }
    })
    .on('change', (change) => {
      if (change.oldValue !== change.newValue) {
        logger.debug(`cover ${name} target changed to`, change.newValue);
      }
    });

  offer(sensor.capabilities);

  const subscriptions = [
    sensor.onPropertyChanged.subscribe(({ property }) => {
      // a service cannot change its type, the accessory builds its services again
      if (property === CoverProperty.Kind && coverService(sensor).serviceType !== serviceType) {
        relayout();
        return;
      }
      show();
    }),
    sensor.onCapabilitiesChanged.subscribe(offer),
  ];

  return {
    services: [service],
    dispose: () => {
      subscriptions.forEach((sub) => sub.dispose());
      service.removeAllListeners();
    },
  };
}

function stateAsPosition(state: CoverState | undefined): number {
  // open while not closed, a moving cover keeps its start so Home shows it moving
  return state === CoverState.Closed || state === CoverState.Opening ? 0 : 100;
}

function tiltAngle(tilt: number): number {
  return Math.round((tilt / 100) * 180 - 90);
}

function bindThermostatService(
  accessory: Accessory,
  sensor: ThermostatControlLike,
  name: string,
  subtype: string | undefined,
  logger: LoggerService,
  unitSystem: UnitSystem,
): SensorServiceBinding {
  const service = accessory.addService(Service.Thermostat, name, subtype);
  const currentMode = service.getCharacteristic(Characteristic.CurrentHeatingCoolingState);
  const targetMode = service.getCharacteristic(Characteristic.TargetHeatingCoolingState);
  const targetModeBase = commandProps(targetMode);
  const offered = (capability: ThermostatCapability) => sensor.hasCapability(capability);
  const targets = () => THERMOSTAT_TARGETS.filter(([characteristic]) => service.testCharacteristic(characteristic));

  const bindTarget = ([characteristic, property]: ThermostatTarget): void => {
    service.getCharacteristic(characteristic).onSet(async (temperature: CharacteristicValue) => {
      await writeSensor(logger, sensor, property, temperature);
    });
  };

  const show = (): void => {
    const mode = sensor.getValue(ThermostatProperty.Mode) ?? ThermostatMode.Off;
    const action = sensor.getValue(ThermostatProperty.Action);
    // dry and fan only have no HomeKit mode, Home keeps showing the last one
    const homeMode = HOMEKIT_MODES[mode];
    if (homeMode !== undefined) targetMode.updateValue(homeMode);
    const heating = offered(ThermostatCapability.Action) ? action === ThermostatAction.Heating || action === ThermostatAction.Preheating : mode === ThermostatMode.Heat;
    const cooling = offered(ThermostatCapability.Action) ? action === ThermostatAction.Cooling : mode === ThermostatMode.Cool;
    currentMode.updateValue(
      heating ? Characteristic.CurrentHeatingCoolingState.HEAT : cooling ? Characteristic.CurrentHeatingCoolingState.COOL : Characteristic.CurrentHeatingCoolingState.OFF,
    );

    const temperature = sensor.getValue(ThermostatProperty.CurrentTemperature);
    if (typeof temperature === 'number') service.getCharacteristic(Characteristic.CurrentTemperature).updateValue(temperature);
    for (const [characteristic, property] of targets()) {
      const char = service.getCharacteristic(characteristic);
      const target = sensor.getValue(property);
      if (typeof target === 'number') char.updateValue(clampToProps(char, target));
    }
    if (service.testCharacteristic(Characteristic.CurrentRelativeHumidity)) {
      service.getCharacteristic(Characteristic.CurrentRelativeHumidity).updateValue(sensor.getValue(ThermostatProperty.CurrentHumidity) ?? 0);
    }
  };

  const narrow = (specs: Record<string, SensorPropertySpec>): void => {
    const homeModes = Object.values(specs[ThermostatProperty.Mode]?.values ?? {}).flatMap((mode) => HOMEKIT_MODES[mode as ThermostatMode] ?? []);
    targetMode.setProps({ validValues: homeModes.length ? [...new Set(homeModes)].sort((a, b) => a - b) : (targetModeBase.validValues ?? null) });
    for (const [characteristic, property] of targets()) {
      narrowRange(service.getCharacteristic(characteristic), propertySpec(sensor.type, specs, property), sensor.getValue(property));
    }
  };

  const offer = (capabilities: readonly string[]): void => {
    if (capabilities.includes(ThermostatCapability.Range) && !service.testCharacteristic(Characteristic.HeatingThresholdTemperature)) {
      TEMPERATURE_TARGETS.slice(1).forEach(bindTarget);
    }
    if (capabilities.includes(ThermostatCapability.Humidity) && !service.testCharacteristic(Characteristic.CurrentRelativeHumidity)) {
      service.addCharacteristic(Characteristic.CurrentRelativeHumidity);
    }
    if (capabilities.includes(ThermostatCapability.TargetHumidity) && !service.testCharacteristic(Characteristic.TargetRelativeHumidity)) {
      bindTarget(TARGET_HUMIDITY);
    }
    narrow(sensor.propertySpecs);
    show();
  };

  targetMode
    .onSet(async (homeMode: CharacteristicValue) => {
      await writeSensor(logger, sensor, ThermostatProperty.Mode, thermostatMode(Number(homeMode), sensor.propertySpecs[ThermostatProperty.Mode]));
    })
    .on('change', (change) => {
      if (change.oldValue !== change.newValue) {
        logger.debug(`thermostat ${name} mode changed to`, change.newValue);
      }
    });

  bindTarget(TEMPERATURE_TARGETS[0]);
  bindDisplayUnits(service, unitSystem);
  offer(sensor.capabilities);

  const subscriptions = [sensor.onPropertyChanged.subscribe(show), sensor.onCapabilitiesChanged.subscribe(offer), sensor.onPropertySpecsChanged.subscribe(narrow)];

  return {
    services: [service],
    dispose: () => {
      subscriptions.forEach((sub) => sub.dispose());
      service.removeAllListeners();
    },
  };
}

function thermostatMode(homeMode: number, spec: SensorPropertySpec | undefined): ThermostatMode {
  if (homeMode === Characteristic.TargetHeatingCoolingState.HEAT) return ThermostatMode.Heat;
  if (homeMode === Characteristic.TargetHeatingCoolingState.COOL) return ThermostatMode.Cool;
  if (homeMode === Characteristic.TargetHeatingCoolingState.OFF) return ThermostatMode.Off;
  const offered = Object.values(spec?.values ?? {});
  return offered.includes(ThermostatMode.HeatCool) || !offered.includes(ThermostatMode.Auto) ? ThermostatMode.HeatCool : ThermostatMode.Auto;
}

function bindDisplayUnits(service: Service, unitSystem: UnitSystem): void {
  // stays writable, iOS refused target temperatures when it was read-only; a write only sets the device display unit
  service.getCharacteristic(Characteristic.TemperatureDisplayUnits).updateValue(displayUnits(unitSystem));
}

function isValveOpen(sensor: ValveControlLike): boolean {
  return sensor.getValue(ValveProperty.TargetState) === ValveState.Open;
}

function isValveInUse(sensor: ValveControlLike): boolean {
  // a moving valve keeps its start, so Home shows it starting or stopping
  const state = sensor.getValue(ValveProperty.CurrentState);
  return state === ValveState.Open || state === ValveState.Closing;
}

function positionZones(zones: IrrigationZone[]): void {
  // zones without an index follow the numbered ones, ordered by name
  const unindexed = zones
    .filter(({ valve }) => !valve.getValue(ValveProperty.Index))
    .sort((a, b) => a.service.displayName.localeCompare(b.service.displayName, 'en', { numeric: true }) || a.valve.id.localeCompare(b.valve.id));
  let position = Math.max(0, ...zones.map(({ valve }) => valve.getValue(ValveProperty.Index) ?? 0));
  for (const { service } of unindexed) {
    const label = service.getCharacteristic(Characteristic.ServiceLabelIndex);
    label.updateValue(clampToProps(label, ++position));
  }
}

function bindValveService(
  accessory: Accessory,
  sensor: ValveControlLike,
  name: string,
  subtype: string | undefined,
  logger: LoggerService,
  relayout: () => void,
): SensorServiceBinding {
  const service = accessory.addService(Service.Valve, name, subtype);
  const active = service.getCharacteristic(Characteristic.Active);
  const inUse = service.getCharacteristic(Characteristic.InUse);
  const valveType = service.getCharacteristic(Characteristic.ValveType);
  const irrigation = isIrrigation(sensor);

  const index = sensor.getValue(ValveProperty.Index) ?? 0;
  if (index > 0) {
    const label = service.getCharacteristic(Characteristic.ServiceLabelIndex);
    label.updateValue(clampToProps(label, index));
  }

  const show = (): void => {
    active.updateValue(isValveOpen(sensor) ? Characteristic.Active.ACTIVE : Characteristic.Active.INACTIVE);
    inUse.updateValue(isValveInUse(sensor) ? Characteristic.InUse.IN_USE : Characteristic.InUse.NOT_IN_USE);
    valveType.updateValue(isIrrigation(sensor) ? Characteristic.ValveType.IRRIGATION : Characteristic.ValveType.GENERIC_VALVE);

    if (service.testCharacteristic(Characteristic.SetDuration)) {
      const duration = service.getCharacteristic(Characteristic.SetDuration);
      const remaining = service.getCharacteristic(Characteristic.RemainingDuration);
      duration.updateValue(clampToProps(duration, sensor.getValue(ValveProperty.Duration) ?? 0));
      remaining.updateValue(clampToProps(remaining, sensor.getValue(ValveProperty.Remaining) ?? 0));
    }
  };

  const narrow = (specs: Record<string, SensorPropertySpec>): void => {
    if (!service.testCharacteristic(Characteristic.SetDuration)) return;
    const duration = service.getCharacteristic(Characteristic.SetDuration);
    const spec = specs[ValveProperty.Duration];
    if (spec?.step) duration.setProps({ minStep: spec.step });
    setRange(
      duration,
      { minValue: Math.max(0, spec?.min ?? 0), maxValue: Math.min(VALVE_DURATION_MAX, spec?.max ?? VALVE_DURATION_MAX) },
      sensor.getValue(ValveProperty.Duration) ?? 0,
    );
  };

  const offer = (capabilities: readonly string[]): void => {
    if (capabilities.includes(ValveCapability.Duration) && !service.testCharacteristic(Characteristic.SetDuration)) {
      service.addCharacteristic(Characteristic.RemainingDuration);
      service.addCharacteristic(Characteristic.SetDuration).onSet(async (seconds: CharacteristicValue) => {
        await writeSensor(logger, sensor, ValveProperty.Duration, seconds);
      });
    }
    narrow(sensor.propertySpecs);
    show();
  };

  active
    .onSet(async (value: CharacteristicValue) => {
      await writeSensor(logger, sensor, ValveProperty.TargetState, value === Characteristic.Active.ACTIVE ? ValveState.Open : ValveState.Closed);
    })
    .on('change', (change) => {
      if (change.oldValue !== change.newValue) {
        logger.debug(`valve ${name} changed to`, change.newValue);
      }
    });

  offer(sensor.capabilities);

  const subscriptions = [
    sensor.onPropertyChanged.subscribe(({ property }) => {
      // the irrigation zones of a device sit under one irrigation system, the accessory builds it again
      if (property === ValveProperty.Kind && sensor.deviceInfo && isIrrigation(sensor) !== irrigation) {
        relayout();
        return;
      }
      show();
    }),
    sensor.onCapabilitiesChanged.subscribe(offer),
    sensor.onPropertySpecsChanged.subscribe(narrow),
  ];

  return {
    services: [service],
    dispose: () => {
      subscriptions.forEach((sub) => sub.dispose());
      service.removeAllListeners();
    },
  };
}

function humidifierKind(sensor: HumidifierControlLike): HumidifierKindMapping {
  const kind = sensor.getValue(HumidifierProperty.Kind);
  return (kind && HUMIDIFIER_KINDS[kind]) ?? HUMIDIFIER_KINDS[HumidifierKind.Humidifier];
}

function bindHumidifierService(
  accessory: Accessory,
  sensor: HumidifierControlLike,
  name: string,
  subtype: string | undefined,
  logger: LoggerService,
  relayout: () => void,
): SensorServiceBinding {
  const kind = humidifierKind(sensor);
  const service = accessory.addService(Service.HumidifierDehumidifier, name, subtype);
  const active = service.getCharacteristic(Characteristic.Active);
  const currentState = service.getCharacteristic(Characteristic.CurrentHumidifierDehumidifierState);
  const humidity = service.getCharacteristic(Characteristic.CurrentRelativeHumidity);
  const threshold = service.getCharacteristic(kind.threshold);

  // the kind is the one target Home offers, it has no modes to switch
  service
    .getCharacteristic(Characteristic.TargetHumidifierDehumidifierState)
    .updateValue(kind.targetState)
    .setProps({ validValues: [kind.targetState] });

  const show = (): void => {
    const on = sensor.getValue(HumidifierProperty.On) ?? false;
    const action = sensor.hasCapability(HumidifierCapability.Action) ? sensor.getValue(HumidifierProperty.Action) : undefined;
    active.updateValue(on ? Characteristic.Active.ACTIVE : Characteristic.Active.INACTIVE);
    currentState.updateValue((action && HUMIDIFIER_ACTIONS[action]) ?? (on ? kind.workingState : Characteristic.CurrentHumidifierDehumidifierState.INACTIVE));

    const target = sensor.getValue(HumidifierProperty.TargetHumidity);
    if (typeof target === 'number') threshold.updateValue(clampToProps(threshold, target));
    // the humidity is required, without a reading Home shows the target
    const current = sensor.hasCapability(HumidifierCapability.Humidity) ? sensor.getValue(HumidifierProperty.CurrentHumidity) : undefined;
    humidity.updateValue(clampToProps(humidity, current ?? Number(threshold.value)));
  };

  const narrow = (specs: Record<string, SensorPropertySpec>): void => {
    narrowRange(threshold, specs[HumidifierProperty.TargetHumidity], sensor.getValue(HumidifierProperty.TargetHumidity));
  };

  active
    .onSet(async (value: CharacteristicValue) => {
      await writeSensor(logger, sensor, HumidifierProperty.On, value === Characteristic.Active.ACTIVE);
    })
    .on('change', (change) => {
      if (change.oldValue !== change.newValue) {
        logger.debug(`humidifier ${name} changed to`, change.newValue);
      }
    });

  threshold.onSet(async (value: CharacteristicValue) => {
    await writeSensor(logger, sensor, HumidifierProperty.TargetHumidity, value);
  });

  narrow(sensor.propertySpecs);
  show();

  const subscriptions = [
    sensor.onPropertyChanged.subscribe(({ property }) => {
      // the kind picks the threshold Home sets, the accessory builds its services again
      if (property === HumidifierProperty.Kind && humidifierKind(sensor) !== kind) {
        relayout();
        return;
      }
      show();
    }),
    sensor.onCapabilitiesChanged.subscribe(show),
    sensor.onPropertySpecsChanged.subscribe(narrow),
  ];

  return {
    services: [service],
    dispose: () => {
      subscriptions.forEach((sub) => sub.dispose());
      service.removeAllListeners();
    },
  };
}

function bindAirPurifierService(
  accessory: Accessory,
  sensor: AirPurifierControlLike,
  name: string,
  subtype: string | undefined,
  logger: LoggerService,
  relayout: () => void,
): SensorServiceBinding {
  const service = accessory.addService(Service.AirPurifier, name, subtype);
  const active = service.getCharacteristic(Characteristic.Active);
  const currentState = service.getCharacteristic(Characteristic.CurrentAirPurifierState);
  const targetState = service.getCharacteristic(Characteristic.TargetAirPurifierState);
  const offered = (capability: AirPurifierCapability) => sensor.hasCapability(capability);
  const filter = offered(AirPurifierCapability.Filter)
    ? accessory.addService(Service.FilterMaintenance, generateValidAccessoryName(`${name} Filter`), `${subtype ?? sensor.id}:filter`)
    : undefined;
  const services = filter ? [service, filter] : [service];
  if (filter) service.addLinkedService(filter);

  const show = (): void => {
    const on = sensor.getValue(AirPurifierProperty.On) ?? false;
    const state = offered(AirPurifierCapability.State) ? sensor.getValue(AirPurifierProperty.State) : undefined;
    const auto = offered(AirPurifierCapability.Auto) && sensor.getValue(AirPurifierProperty.Auto);
    active.updateValue(on ? Characteristic.Active.ACTIVE : Characteristic.Active.INACTIVE);
    currentState.updateValue(
      (state && PURIFIER_STATES[state]) ?? (on ? Characteristic.CurrentAirPurifierState.PURIFYING_AIR : Characteristic.CurrentAirPurifierState.INACTIVE),
    );
    targetState.updateValue(auto ? Characteristic.TargetAirPurifierState.AUTO : Characteristic.TargetAirPurifierState.MANUAL);

    if (service.testCharacteristic(Characteristic.RotationSpeed)) {
      const speed = service.getCharacteristic(Characteristic.RotationSpeed);
      speed.updateValue(clampToProps(speed, sensor.getValue(AirPurifierProperty.Speed) ?? 100));
    }
    if (service.testCharacteristic(Characteristic.LockPhysicalControls)) {
      service
        .getCharacteristic(Characteristic.LockPhysicalControls)
        .updateValue(
          sensor.getValue(AirPurifierProperty.ChildLock)
            ? Characteristic.LockPhysicalControls.CONTROL_LOCK_ENABLED
            : Characteristic.LockPhysicalControls.CONTROL_LOCK_DISABLED,
        );
    }

    if (!filter) return;
    filter
      .getCharacteristic(Characteristic.FilterChangeIndication)
      .updateValue(
        sensor.getValue(AirPurifierProperty.FilterChange) ? Characteristic.FilterChangeIndication.CHANGE_FILTER : Characteristic.FilterChangeIndication.FILTER_OK,
      );
    // a filter that only reports a change gets no life level
    const life = sensor.getValue(AirPurifierProperty.FilterLife);
    if (typeof life === 'number') {
      const level = filter.getCharacteristic(Characteristic.FilterLifeLevel);
      level.updateValue(clampToProps(level, life));
    }
  };

  const narrow = (specs: Record<string, SensorPropertySpec>): void => {
    if (!service.testCharacteristic(Characteristic.RotationSpeed)) return;
    narrowRange(service.getCharacteristic(Characteristic.RotationSpeed), specs[AirPurifierProperty.Speed], sensor.getValue(AirPurifierProperty.Speed));
  };

  const offer = (capabilities: readonly string[]): void => {
    const auto = capabilities.includes(AirPurifierCapability.Auto);
    // setProps clamps a value outside the new values with a warning, so the value moves first
    if (!auto) targetState.updateValue(Characteristic.TargetAirPurifierState.MANUAL);
    targetState.setProps({
      validValues: auto ? [Characteristic.TargetAirPurifierState.MANUAL, Characteristic.TargetAirPurifierState.AUTO] : [Characteristic.TargetAirPurifierState.MANUAL],
    });
    if (capabilities.includes(AirPurifierCapability.Speed) && !service.testCharacteristic(Characteristic.RotationSpeed)) {
      service.addCharacteristic(Characteristic.RotationSpeed).onSet(async (speed: CharacteristicValue) => {
        await writeSensor(logger, sensor, AirPurifierProperty.Speed, speed);
      });
    }
    if (capabilities.includes(AirPurifierCapability.ChildLock) && !service.testCharacteristic(Characteristic.LockPhysicalControls)) {
      service.addCharacteristic(Characteristic.LockPhysicalControls).onSet(async (lock: CharacteristicValue) => {
        await writeSensor(logger, sensor, AirPurifierProperty.ChildLock, lock === Characteristic.LockPhysicalControls.CONTROL_LOCK_ENABLED);
      });
    }
    narrow(sensor.propertySpecs);
    show();
  };

  active
    .onSet(async (value: CharacteristicValue) => {
      await writeSensor(logger, sensor, AirPurifierProperty.On, value === Characteristic.Active.ACTIVE);
    })
    .on('change', (change) => {
      if (change.oldValue !== change.newValue) {
        logger.debug(`air purifier ${name} changed to`, change.newValue);
      }
    });

  targetState.onSet(async (value: CharacteristicValue) => {
    if (offered(AirPurifierCapability.Auto)) await writeSensor(logger, sensor, AirPurifierProperty.Auto, value === Characteristic.TargetAirPurifierState.AUTO);
  });

  offer(sensor.capabilities);

  const subscriptions = [
    sensor.onPropertyChanged.subscribe(show),
    sensor.onCapabilitiesChanged.subscribe((capabilities) => {
      // the filter is a service of its own, the accessory builds its services again
      if (capabilities.includes(AirPurifierCapability.Filter) !== Boolean(filter)) {
        relayout();
        return;
      }
      offer(capabilities);
    }),
    sensor.onPropertySpecsChanged.subscribe(narrow),
  ];

  return {
    services,
    dispose: () => {
      subscriptions.forEach((sub) => sub.dispose());
      services.forEach((item) => item.removeAllListeners());
    },
  };
}

function waterHeaterModes(specs: Readonly<Record<string, SensorPropertySpec>>): WaterHeaterMode[] {
  return Object.values(propertySpec(SensorType.WaterHeater, specs, WaterHeaterProperty.Mode)?.values ?? {}) as WaterHeaterMode[];
}

function offersOff(specs: Readonly<Record<string, SensorPropertySpec>>): boolean {
  return waterHeaterModes(specs).includes(WaterHeaterMode.Off);
}

function resumeMode(sensor: WaterHeaterControlLike): WaterHeaterMode | undefined {
  const offered = waterHeaterModes(sensor.propertySpecs);
  const last = lastModes.get(sensor.id);
  return last && offered.includes(last) ? last : offered.find((mode) => mode !== WaterHeaterMode.Off);
}

function bindWaterHeaterService(
  accessory: Accessory,
  sensor: WaterHeaterControlLike,
  name: string,
  subtype: string | undefined,
  logger: LoggerService,
  unitSystem: UnitSystem,
): SensorServiceBinding {
  const service = accessory.addService(Service.HeaterCooler, name, subtype);
  const active = service.getCharacteristic(Characteristic.Active);
  const activePerms = active.props.perms;
  const currentState = service.getCharacteristic(Characteristic.CurrentHeaterCoolerState);
  const temperature = service.getCharacteristic(Characteristic.CurrentTemperature);
  const threshold = service.getCharacteristic(Characteristic.HeatingThresholdTemperature);
  // without an off mode Home cannot turn it off, it shows as running
  const running = () => !offersOff(sensor.propertySpecs) || (sensor.getValue(WaterHeaterProperty.Mode) ?? WaterHeaterMode.Off) !== WaterHeaterMode.Off;

  service
    .getCharacteristic(Characteristic.TargetHeaterCoolerState)
    .updateValue(Characteristic.TargetHeaterCoolerState.HEAT)
    .setProps({ validValues: [Characteristic.TargetHeaterCoolerState.HEAT] });

  const show = (): void => {
    const mode = sensor.getValue(WaterHeaterProperty.Mode);
    if (mode && mode !== WaterHeaterMode.Off) lastModes.set(sensor.id, mode);

    const target = sensor.getValue(WaterHeaterProperty.TargetTemperature);
    if (typeof target === 'number') threshold.updateValue(clampToProps(threshold, target));
    // the temperature is required, without a reading Home shows the target
    const water = sensor.getValue(WaterHeaterProperty.CurrentTemperature);
    temperature.updateValue(clampToProps(temperature, water ?? Number(threshold.value)));

    const on = running();
    const heating = water !== undefined && water < Number(threshold.value);
    active.updateValue(on ? Characteristic.Active.ACTIVE : Characteristic.Active.INACTIVE);
    currentState.updateValue(
      !on ? Characteristic.CurrentHeaterCoolerState.INACTIVE : heating ? Characteristic.CurrentHeaterCoolerState.HEATING : Characteristic.CurrentHeaterCoolerState.IDLE,
    );
  };

  const narrow = (specs: Record<string, SensorPropertySpec>): void => {
    active.setProps({ perms: offersOff(specs) ? activePerms : [Perms.NOTIFY, Perms.PAIRED_READ] });
    narrowRange(threshold, propertySpec(sensor.type, specs, WaterHeaterProperty.TargetTemperature), sensor.getValue(WaterHeaterProperty.TargetTemperature));
    show();
  };

  active
    .onSet(async (value: CharacteristicValue) => {
      const on = value === Characteristic.Active.ACTIVE;
      if (on === running()) return;
      const mode = on ? resumeMode(sensor) : WaterHeaterMode.Off;
      if (mode) await writeSensor(logger, sensor, WaterHeaterProperty.Mode, mode);
    })
    .on('change', (change) => {
      if (change.oldValue !== change.newValue) {
        logger.debug(`water heater ${name} changed to`, change.newValue);
      }
    });

  threshold.onSet(async (value: CharacteristicValue) => {
    await writeSensor(logger, sensor, WaterHeaterProperty.TargetTemperature, value);
  });

  bindDisplayUnits(service, unitSystem);
  narrow(sensor.propertySpecs);

  const subscriptions = [sensor.onPropertyChanged.subscribe(show), sensor.onPropertySpecsChanged.subscribe(narrow)];

  return {
    services: [service],
    dispose: () => {
      subscriptions.forEach((sub) => sub.dispose());
      service.removeAllListeners();
    },
  };
}

function robotCommand(sensor: RobotControlLike, specs: Readonly<Record<string, SensorPropertySpec>>, on: boolean): string | undefined {
  const robot = ROBOTS[sensor.type];
  const offered = Object.values(propertySpec(sensor.type, specs, VacuumProperty.Command)?.values ?? {});
  return (on ? robot.on : robot.off).find((command) => offered.includes(command));
}

function bindRobotService(accessory: Accessory, sensor: RobotControlLike, name: string, subtype: string | undefined, logger: LoggerService): SensorServiceBinding {
  const service = accessory.addService(Service.Switch, name, subtype);
  const on = service.getCharacteristic(Characteristic.On);
  const onPerms = on.props.perms;

  const show = (): void => {
    on.updateValue(sensor.getValue(VacuumProperty.Activity) === ROBOTS[sensor.type].working);
  };

  const narrow = (specs: Record<string, SensorPropertySpec>): void => {
    // without any command Home only shows whether it works
    const command = robotCommand(sensor, specs, true) ?? robotCommand(sensor, specs, false);
    on.setProps({ perms: command ? onPerms : [Perms.NOTIFY, Perms.PAIRED_READ] });
  };

  on.onSet(async (value: CharacteristicValue) => {
    const command = robotCommand(sensor, sensor.propertySpecs, Boolean(value));
    if (command) {
      await writeSensor(logger, sensor, VacuumProperty.Command, command);
      return;
    }
    // hap stores the written value after this returns
    setTimeout(show, 0);
  }).on('change', (change) => {
    if (change.oldValue !== change.newValue) {
      logger.debug(`robot ${name} changed to`, change.newValue);
    }
  });

  narrow(sensor.propertySpecs);
  show();

  const subscriptions = [
    sensor.onPropertyChanged.subscribe(({ property }) => {
      // the command reads empty again right after, only the activity moves the switch
      if (property === VacuumProperty.Activity) show();
    }),
    sensor.onPropertySpecsChanged.subscribe(narrow),
  ];

  return {
    services: [service],
    dispose: () => {
      subscriptions.forEach((sub) => sub.dispose());
      service.removeAllListeners();
    },
  };
}
