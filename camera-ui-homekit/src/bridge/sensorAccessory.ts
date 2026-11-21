import {
  CarbonDioxideProperty,
  CarbonMonoxideProperty,
  ContactProperty,
  DoorbellProperty,
  GarageProperty,
  GarageState,
  HumidityProperty,
  IlluminanceProperty,
  LeakProperty,
  LightCapability,
  LightProperty,
  LockProperty,
  LockState,
  MotionProperty,
  OccupancyProperty,
  SecuritySystemProperty,
  SecuritySystemState,
  SensorType,
  SirenProperty,
  SmokeProperty,
  SwitchProperty,
  TemperatureProperty,
  VibrationProperty,
} from '@camera.ui/sdk';

import { Categories, Characteristic, Service } from '../hap.js';
import { bindBatteryCharacteristics } from '../utils/battery.js';
import { isBatteryInfo, isLightControl } from '../utils/utils.js';

import type { BatteryInfoLike, Disposable, LightControlLike, LoggerService, SensorLike, SensorPropertySpec } from '@camera.ui/sdk';
import type { Accessory, CharacteristicProps, CharacteristicValue } from '../hap.js';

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
}

type CommandProps = Pick<CharacteristicProps, 'minValue' | 'maxValue' | 'minStep' | 'validValues'>;

interface TriggerBinding {
  property: string;
  characteristic: HAPCharacteristicConstructor;
  triggerValue: CharacteristicValue;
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

const NOT_EXPORTED = 'not exported';

type SensorService = SensorServiceConfig | typeof LIGHT | typeof BATTERY | typeof NOT_EXPORTED;

const SENSOR_SERVICES: Record<SensorType, SensorService> = {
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
      triggerValue: Characteristic.ProgrammableSwitchEvent.SINGLE_PRESS,
    },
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
        toHAP: (v) =>
          v === LockState.Secured
            ? Characteristic.LockCurrentState.SECURED
            : v === LockState.Unsecured
              ? Characteristic.LockCurrentState.UNSECURED
              : Characteristic.LockCurrentState.UNKNOWN,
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
  [SensorType.Object]: NOT_EXPORTED,
  [SensorType.Audio]: NOT_EXPORTED,
  [SensorType.Face]: NOT_EXPORTED,
  [SensorType.FaceEmbedder]: NOT_EXPORTED,
  [SensorType.PersonEmbedder]: NOT_EXPORTED,
  [SensorType.Segmenter]: NOT_EXPORTED,
  [SensorType.LicensePlate]: NOT_EXPORTED,
  [SensorType.Classifier]: NOT_EXPORTED,
  [SensorType.Clip]: NOT_EXPORTED,
  [SensorType.ObjectAssist]: NOT_EXPORTED,
  [SensorType.Gas]: NOT_EXPORTED,
  [SensorType.Heat]: NOT_EXPORTED,
  [SensorType.Cold]: NOT_EXPORTED,
  [SensorType.Tamper]: NOT_EXPORTED,
  [SensorType.Problem]: NOT_EXPORTED,
  [SensorType.Power]: NOT_EXPORTED,
  [SensorType.PTZ]: NOT_EXPORTED,
  [SensorType.Battery]: BATTERY,
};

export interface SensorServiceBinding {
  service: Service;
  dispose: () => void;
}

export function isBridgeable(sensor: SensorLike): boolean {
  return serviceSpec(sensor) !== NOT_EXPORTED;
}

export function sensorCategory(sensor: SensorLike): Categories {
  const spec = serviceSpec(sensor);
  if (spec === LIGHT) return Categories.LIGHTBULB;
  return typeof spec === 'object' ? spec.category : Categories.OTHER;
}

export function addSensorService(
  accessory: Accessory,
  sensor: SensorLike,
  name: string,
  subtype: string | undefined,
  logger: LoggerService,
): SensorServiceBinding | undefined {
  if (isLightControl(sensor)) {
    return bindLightService(accessory, sensor, name, subtype, logger);
  }
  if (isBatteryInfo(sensor)) {
    return bindBatteryService(accessory, sensor, name, subtype, logger);
  }

  const spec = serviceSpec(sensor);
  return typeof spec === 'object' ? bindConfiguredService(accessory, sensor, name, subtype, spec, logger) : undefined;
}

function serviceSpec(sensor: SensorLike): SensorService {
  // a newer camera.ui can hand out a type this version does not know
  return SENSOR_SERVICES[sensor.type] ?? NOT_EXPORTED;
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

  for (const binding of config.bindings) {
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
        await sensor.updateValue(binding.property, binding.fromHAP ? binding.fromHAP(value) : value);
      });
    }

    char.on('change', (change) => {
      if (change.oldValue !== change.newValue) {
        logger.debug(`${config.typeName} ${name} ${binding.property} changed to`, change.newValue);
      }
    });

    char.updateValue(toCharacteristicValue(char, binding, sensor.getValue(binding.property) ?? binding.defaultValue));
  }

  subscriptions.push(
    sensor.onPropertyChanged.subscribe(({ property, value }) => {
      if (property === config.trigger?.property && value === true) {
        logger.debug(`${config.typeName} ${name} triggered`);
        service.getCharacteristic(config.trigger.characteristic).updateValue(config.trigger.triggerValue);
        return;
      }

      for (const binding of config.bindings) {
        if (property === binding.property) {
          const char = service.getCharacteristic(binding.characteristic);
          char.updateValue(toCharacteristicValue(char, binding, value));
        }
      }
    }),

    sensor.onPropertySpecsChanged.subscribe((specs) => {
      for (const { binding, char, base } of narrowable) narrowProps(char, base, specs[binding.property]);
    }),
  );

  return {
    service,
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

  return Math.min(char.props.maxValue ?? Infinity, Math.max(char.props.minValue ?? -Infinity, hapValue));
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

function bindBatteryService(accessory: Accessory, sensor: BatteryInfoLike, name: string, subtype: string | undefined, logger: LoggerService): SensorServiceBinding {
  const service = accessory.addService(Service.Battery, name, subtype);
  const subscription = bindBatteryCharacteristics(service, sensor, logger);
  return {
    service,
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
        await sensor.updateValue(LightProperty.Brightness, value);
      })
      .on('change', (change) => {
        if (change.oldValue !== change.newValue) {
          logger.debug(`Light ${displayName} brightness changed to`, change.newValue);
        }
      });

    const brightness = sensor.getValue(LightProperty.Brightness) ?? 100;
    service.getCharacteristic(Characteristic.Brightness).updateValue(brightness as CharacteristicValue);
  };

  service
    .getCharacteristic(Characteristic.On)
    .onSet(async (value: CharacteristicValue) => {
      await sensor.updateValue(LightProperty.On, value);
    })
    .on('change', (change) => {
      if (change.oldValue !== change.newValue) {
        logger.debug(`Light ${displayName} changed to`, change.newValue);
      }
    });

  service.getCharacteristic(Characteristic.On).updateValue((sensor.getValue(LightProperty.On) ?? false) as CharacteristicValue);

  if (sensor.hasCapability(LightCapability.Brightness)) {
    addBrightnessCharacteristic();
  }

  subscriptions.push(
    sensor.onPropertyChanged.subscribe(({ property, value }) => {
      if (property === LightProperty.On) {
        service.getCharacteristic(Characteristic.On).updateValue(value as CharacteristicValue);
      } else if (property === LightProperty.Brightness && sensor.hasCapability(LightCapability.Brightness)) {
        service.getCharacteristic(Characteristic.Brightness).updateValue(value as CharacteristicValue);
      }
    }),

    sensor.onCapabilitiesChanged.subscribe((capabilities) => {
      if (capabilities.includes(LightCapability.Brightness)) {
        addBrightnessCharacteristic();
      }
    }),

    sensor.onPropertySpecsChanged.subscribe((specs) => {
      if (brightnessBase) narrowProps(service.getCharacteristic(Characteristic.Brightness), brightnessBase, specs[LightProperty.Brightness]);
    }),
  );

  return {
    service,
    dispose: () => {
      subscriptions.forEach((sub) => sub.dispose());
      service.removeAllListeners();
    },
  };
}
