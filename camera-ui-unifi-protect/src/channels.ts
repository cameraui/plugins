import {
  AirQualityCapability,
  AirQualityInfo,
  AirQualityProperty,
  BatteryCapability,
  BatteryInfo,
  ButtonPress,
  ButtonTrigger,
  CarbonDioxideInfo,
  CarbonMonoxideSensor,
  ColdSensor,
  ContactSensor,
  GlassBreakSensor,
  HeatSensor,
  HumidityInfo,
  IlluminanceInfo,
  LeakSensor,
  MotionSensor,
  PresenceSensor,
  ProblemSensor,
  SensorType,
  SmokeSensor,
  TamperSensor,
  TemperatureInfo,
} from '@camera.ui/sdk';

import { ProtectChime, ProtectLight, ProtectRelayOutput, ProtectSiren, ProtectSpeaker, ProtectStatusLight } from './controls.js';

import type { DeviceInfo, DiscoveredSensor, Sensor, SensorOptions } from '@camera.ui/sdk';
import type { ProtectChimeConfig, ProtectFobConfig, ProtectLightConfig, ProtectRelayConfig, ProtectSensorConfig, ProtectSirenConfig } from 'unifi-protect';
import type { ControlContext } from './controls.js';
import type { ProtectHubConfig, ProtectSpeakerConfig } from './types.js';

export type ProtectDevice =
  | { modelKey: 'sensor'; config: ProtectSensorConfig }
  | { modelKey: 'light'; config: ProtectLightConfig }
  | { modelKey: 'relay'; config: ProtectRelayConfig }
  | { modelKey: 'siren'; config: ProtectSirenConfig }
  | { modelKey: 'linkstation'; config: ProtectHubConfig }
  | { modelKey: 'fob'; config: ProtectFobConfig }
  | { modelKey: 'chime'; config: ProtectChimeConfig }
  | { modelKey: 'speaker'; config: ProtectSpeakerConfig };

export type DeviceModelKey = ProtectDevice['modelKey'];

export interface ChannelAddress {
  deviceId: string;
  kind: string;
  channel?: number;
}

export interface DeviceSensor {
  sensor: Sensor<any, any, any>;
  update(device: ProtectDevice): void;
}

export interface ChannelDevice {
  device: DeviceInfo;
  primary: boolean;
}

interface Channel {
  kind: string;
  channel?: number;
  type: SensorType;
  label: string;
}

type ChannelState = boolean | number | undefined;

type ConfigOf<K extends DeviceModelKey> = Extract<ProtectDevice, { modelKey: K }>['config'];

const DEVICE_MODEL_KEYS: readonly string[] = ['sensor', 'light', 'relay', 'siren', 'linkstation', 'fob', 'chime', 'speaker'] satisfies DeviceModelKey[];
const UP_SENSE = 'UFP-SENSE';
const OPENING_MOUNTS = ['door', 'window', 'garage'];
const HUB_INPUT_TYPES: Record<string, SensorType> = {
  ENTRY: SensorType.Contact,
  MOTION: SensorType.Motion,
  SMOKE: SensorType.Smoke,
  GLASS_BREAK: SensorType.GlassBreak,
  EMERGENCY_BUTTON: SensorType.Button,
};
const HUB_INPUT_FAULTS = ['fault', 'short', 'cut'];
const HUB_EMERGENCY_CHANNEL = '32';
const LED_KIND = 'led';
const PRIMARY_SENSOR_KINDS = ['contact', 'leak', 'smoke', 'carbonMonoxide', 'glassBreak', 'motion', 'airQuality', 'carbonDioxide', 'temperature'];
// a button's channel is its place here, adopted buttons keep their ids
const FOB_BUTTONS = [
  { wire: 'panic', label: 'Panic' },
  { wire: 'disarm', label: 'Disarm' },
  { wire: 'night', label: 'Night' },
  { wire: 'arm', label: 'Arm' },
  { wire: 'right', label: 'Right' },
  { wire: 'left', label: 'Left' },
];
// a product without buttons has a single one
const FOB_PRODUCTS = [
  { marketName: 'USL Fob', type: 'USL-Fob', buttons: ['panic', 'disarm', 'night', 'arm', 'right', 'left'], presence: true },
  { marketName: 'USL Alarm Keypad', type: 'USL-Alarm-Keypad', buttons: ['panic', 'disarm', 'night', 'arm'], presence: false },
  { marketName: 'USL Button', type: 'USL-Button', buttons: undefined, presence: false },
];
const FOB_HOME = 'ONLINE';
const PRESS_TYPES: Record<string, ButtonPress> = { press: ButtonPress.Single, doublePress: ButtonPress.Double, longPress: ButtonPress.Long };
const AIR_QUALITY_READINGS = [
  { property: AirQualityProperty.Aqi, capability: AirQualityCapability.Aqi, metric: 'aqi' },
  { property: AirQualityProperty.Pm25, capability: AirQualityCapability.Pm25, metric: 'pm2p5' },
  { property: AirQualityProperty.Pm10, capability: AirQualityCapability.Pm10, metric: 'pm10p0' },
] as const;

// a floodlight only reports when its motion starts
const MOTION_HOLD_MS = 10_000;

const BINARY_SENSORS = {
  [SensorType.Contact]: ContactSensor,
  [SensorType.Leak]: LeakSensor,
  [SensorType.Tamper]: TamperSensor,
  [SensorType.Smoke]: SmokeSensor,
  [SensorType.CarbonMonoxide]: CarbonMonoxideSensor,
  [SensorType.GlassBreak]: GlassBreakSensor,
  [SensorType.Problem]: ProblemSensor,
  [SensorType.Heat]: HeatSensor,
  [SensorType.Cold]: ColdSensor,
  [SensorType.Presence]: PresenceSensor,
};

const INFO_SENSORS = {
  [SensorType.Temperature]: TemperatureInfo,
  [SensorType.Humidity]: HumidityInfo,
  [SensorType.Illuminance]: IlluminanceInfo,
  [SensorType.CarbonDioxide]: CarbonDioxideInfo,
};

export class ProtectMotion extends MotionSensor {
  private holdTimer?: NodeJS.Timeout;

  public pulse(): void {
    this.reportDetections(true);
    clearTimeout(this.holdTimer);
    this.holdTimer = setTimeout(() => this.reportDetections(false), MOTION_HOLD_MS);
  }

  protected override onStop(): void {
    clearTimeout(this.holdTimer);
  }
}

class ProtectBattery extends BatteryInfo {
  constructor(name: string, options: SensorOptions) {
    super(name, options);
    this.capabilities = [BatteryCapability.LowBattery];
  }

  public sync(device: ProtectDevice): void {
    const status =
      device.modelKey === 'fob' ? device.config.wirelessConnectionState.batteryStatus : device.modelKey === 'sensor' ? device.config.batteryStatus : undefined;
    if (!status) return;
    if (status.percentage !== null) this.setLevel(status.percentage);
    this.setLow(status.isLow);
  }
}

class ProtectAirQuality extends AirQualityInfo {
  constructor(name: string, options: SensorOptions) {
    super(name, options);
    this.capabilities = AIR_QUALITY_READINGS.map((reading) => reading.capability);
  }

  public sync({ airQuality }: ProtectSensorConfig): void {
    for (const { property, metric } of AIR_QUALITY_READINGS) {
      const value = airQuality?.[metric]?.value;
      if (typeof value === 'number') this.setReading(property, value);
    }
  }
}

export function isDeviceModelKey(key: string): key is DeviceModelKey {
  return DEVICE_MODEL_KEYS.includes(key);
}

export function pressOf(pressType: string): ButtonPress | undefined {
  return PRESS_TYPES[pressType];
}

export function isPressedButton({ kind, channel }: ChannelAddress, button: string): boolean {
  if (kind !== 'button') return false;
  return channel === undefined || FOB_BUTTONS[channel]?.wire === button;
}

export function isHubButton({ kind, channel }: ChannelAddress, pin: string): boolean {
  return kind === 'input' && String(channel) === pin;
}

export function nativeId({ deviceId, kind, channel }: ChannelAddress): string {
  return channel === undefined ? `${deviceId}:${kind}` : `${deviceId}:${kind}:${channel}`;
}

export function parseNativeId(id: string): ChannelAddress {
  const [deviceId, kind = '', channel] = id.split(':');
  return { deviceId, kind, ...(channel !== undefined && { channel: Number(channel) }) };
}

export function deviceName(device: ProtectDevice): string {
  const { config } = device;
  return config.name ?? config.displayName ?? config.type ?? device.modelKey;
}

export function discoverDevice(device: ProtectDevice): DiscoveredSensor[] {
  const channels = deviceChannels(device);
  const main = primaryChannel(device, channels);
  const info = deviceInfo(device);
  return channels.map((channel) => ({
    id: nativeId({ deviceId: device.config.id, kind: channel.kind, channel: channel.channel }),
    name: channel.label,
    type: channel.type,
    address: device.config.mac,
    device: info,
    primary: channel === main,
  }));
}

export function channelDevice(device: ProtectDevice, address: ChannelAddress): ChannelDevice {
  const main = primaryChannel(device, deviceChannels(device));
  return { device: deviceInfo(device), primary: main?.kind === address.kind && main.channel === address.channel };
}

export function hasChannel(device: ProtectDevice, address: ChannelAddress): boolean {
  return deviceChannels(device).some((channel) => channel.kind === address.kind && channel.channel === address.channel);
}

export function createDeviceSensor(type: SensorType, address: ChannelAddress, name: string, context: ControlContext): DeviceSensor | undefined {
  const options = { nativeId: nativeId(address) };
  const state = (device: ProtectDevice): ChannelState => channelState(device, address);

  if (type in BINARY_SENSORS) {
    const sensor = new BINARY_SENSORS[type as keyof typeof BINARY_SENSORS](name, options);
    return {
      sensor,
      update: (device) => {
        const value = state(device);
        if (value !== undefined) sensor.setDetected(Boolean(value));
      },
    };
  }
  if (type in INFO_SENSORS) {
    const sensor = new INFO_SENSORS[type as keyof typeof INFO_SENSORS](name, options);
    return {
      sensor,
      update: (device) => {
        const value = state(device);
        if (typeof value === 'number') sensor.setCurrent(value);
      },
    };
  }

  switch (type) {
    case SensorType.Motion: {
      const sensor = new ProtectMotion(name, options);
      return {
        sensor,
        update: (device) => {
          const value = state(device);
          if (value !== undefined) sensor.reportDetections(Boolean(value));
        },
      };
    }
    case SensorType.Light:
      return syncedSensor('light', new ProtectLight(context, address.deviceId, name, options));
    case SensorType.Switch: {
      if (address.kind !== LED_KIND) return syncedSensor('relay', new ProtectRelayOutput(context, address.deviceId, address.channel ?? 0, name, options));
      const sensor = new ProtectStatusLight(context, address.deviceId, name, options);
      return { sensor, update: (device) => sensor.sync(device) };
    }
    case SensorType.Battery: {
      const sensor = new ProtectBattery(name, options);
      return { sensor, update: (device) => sensor.sync(device) };
    }
    case SensorType.AirQuality:
      return syncedSensor('sensor', new ProtectAirQuality(name, options));
    case SensorType.Button: {
      const index = address.channel === undefined ? undefined : address.channel + 1;
      const presses = address.kind === 'input' ? [] : [ButtonPress.Double, ButtonPress.Long];
      return { sensor: new ButtonTrigger(name, { ...options, index, presses }), update: () => {} };
    }
    case SensorType.Chime:
      return address.kind === 'speaker'
        ? syncedSensor('speaker', new ProtectSpeaker(context, address.deviceId, name, options))
        : syncedSensor('chime', new ProtectChime(context, address.deviceId, name, options));
    case SensorType.Siren:
      return syncedSensor('siren', new ProtectSiren(context, address.deviceId, name, options));
  }
}

function syncedSensor<K extends DeviceModelKey>(modelKey: K, sensor: Sensor<any, any, any> & { sync(config: ConfigOf<K>): void }): DeviceSensor {
  return {
    sensor,
    update: (device) => {
      if (device.modelKey === modelKey) sensor.sync(device.config as ConfigOf<K>);
    },
  };
}

function deviceInfo(device: ProtectDevice): DeviceInfo {
  const { config } = device;
  return {
    id: config.id,
    name: deviceName(device),
    manufacturer: 'Ubiquiti',
    model: config.marketName ?? config.type,
    firmware: config.firmwareVersion ?? undefined,
  };
}

function primaryChannel(device: ProtectDevice, channels: Channel[]): Channel | undefined {
  switch (device.modelKey) {
    case 'sensor':
      return PRIMARY_SENSOR_KINDS.map((kind) => channels.find((channel) => channel.kind === kind)).find(Boolean);
    case 'linkstation':
    case 'fob':
      return undefined;
    default:
      return channels[0];
  }
}

function deviceChannels(device: ProtectDevice): Channel[] {
  switch (device.modelKey) {
    case 'sensor':
      return sensorChannels(device.config);
    case 'light':
      return [{ kind: 'light', type: SensorType.Light, label: 'Light' }, { kind: 'motion', type: SensorType.Motion, label: 'Motion' }, statusLight()];
    case 'relay':
      return [
        ...device.config.outputs.map((output) => ({ kind: 'output', channel: output.id, type: SensorType.Switch, label: output.name ?? `Output ${output.id + 1}` })),
        ...device.config.inputs.map((input) => ({ kind: 'input', channel: input.id, type: SensorType.Contact, label: input.name ?? `Input ${input.id + 1}` })),
        ...(device.config.ledSettings ? [statusLight()] : []),
      ];
    case 'siren':
      return [{ kind: 'siren', type: SensorType.Siren, label: 'Siren' }, ...(device.config.featureFlags.hasLedStatus ? [statusLight()] : [])];
    case 'linkstation':
      return hubChannels(device.config);
    case 'fob':
      return fobChannels(device.config);
    case 'chime':
      return [{ kind: 'chime', type: SensorType.Chime, label: 'Chime' }];
    case 'speaker':
      return [{ kind: 'speaker', type: SensorType.Chime, label: 'Speaker' }];
  }
}

function statusLight(): Channel {
  return { kind: LED_KIND, type: SensorType.Switch, label: 'Status Light' };
}

function sensorChannels(config: ProtectSensorConfig): Channel[] {
  const flags = config.featureFlags;
  const upSense = config.type === UP_SENSE;
  const airQuality = Boolean(config.type?.startsWith('UP-AirQuality'));
  const smokeDetector = Boolean(config.type?.startsWith('USL-Smoke'));
  // an up-sense picks its detection from the mount type, other sensors from their settings
  const leak = config.mountType === 'leak' || (!upSense && config.leakSettings?.isInternalEnabled);
  const alarms = !upSense || config.alarmSettings?.isEnabled;
  const temperature = airQuality || (flags.temperature && config.temperatureSettings?.isEnabled);
  const limits = temperature ? temperatureLimits(config) : undefined;

  const channels: Channel[] = [];
  const add = (enabled: unknown, kind: string, type: SensorType, label: string): void => {
    if (enabled) channels.push({ kind, type, label });
  };
  add(flags.open && OPENING_MOUNTS.includes(config.mountType), 'contact', SensorType.Contact, 'Contact');
  add(flags.motion && config.motionSettings?.isEnabled, 'motion', SensorType.Motion, 'Motion');
  add(temperature, 'temperature', SensorType.Temperature, 'Temperature');
  add(typeof limits?.highThreshold === 'number', 'heat', SensorType.Heat, 'Heat');
  add(typeof limits?.lowThreshold === 'number', 'cold', SensorType.Cold, 'Cold');
  add(airQuality || (flags.humidity && config.humiditySettings?.isEnabled), 'humidity', SensorType.Humidity, 'Humidity');
  add(flags.light && config.lightSettings?.isEnabled, 'illuminance', SensorType.Illuminance, 'Light Level');
  add(airQuality, 'carbonDioxide', SensorType.CarbonDioxide, 'CO2');
  add(flags.waterLeak && leak, 'leak', SensorType.Leak, 'Leak');
  add((flags.waterLeak?.channelCount ?? 0) > 1 && config.leakSettings?.isExternalEnabled, 'externalLeak', SensorType.Leak, 'External Leak');
  add(flags.tamper, 'tamper', SensorType.Tamper, 'Tamper');
  add(alarms && flags.alarmTypes?.includes('smoke'), 'smoke', SensorType.Smoke, 'Smoke');
  add(alarms && flags.alarmTypes?.includes('CO'), 'carbonMonoxide', SensorType.CarbonMonoxide, 'Carbon Monoxide');
  add(flags.glassBreak && config.glassBreakSettings?.isEnabled, 'glassBreak', SensorType.GlassBreak, 'Glass Break');
  // an up sense has the smoke flag too, it only hears other alarms
  add(smokeDetector, 'problem', SensorType.Problem, 'Problem');
  add(airQuality, 'airQuality', SensorType.AirQuality, 'Air Quality');
  add(flags.button, 'button', SensorType.Button, 'Button');
  add(!airQuality && !config.type?.startsWith('USL-Smoke-AC'), 'battery', SensorType.Battery, 'Battery');
  add(config.ledSettings, LED_KIND, SensorType.Switch, 'Status Light');
  return channels;
}

function temperatureLimits(config: ProtectSensorConfig): { lowThreshold: number | null; highThreshold: number | null } | undefined {
  const settings = config.type?.startsWith('UP-AirQuality') ? config.airQualitySettings?.temperatureSettings : config.temperatureSettings;
  return settings?.isEnabled ? settings : undefined;
}

function fobChannels(config: ProtectFobConfig): Channel[] {
  const product = FOB_PRODUCTS.find((candidate) => config.marketName === candidate.marketName || config.type?.startsWith(candidate.type));
  const wires = product?.buttons;
  const buttons: Channel[] = wires
    ? FOB_BUTTONS.flatMap(({ wire, label }, channel) => (wires.includes(wire) ? [{ kind: 'button', channel, type: SensorType.Button, label }] : []))
    : product
      ? [{ kind: 'button', type: SensorType.Button, label: 'Button' }]
      : [];
  return [
    ...buttons,
    ...(product?.presence ? [{ kind: 'presence', type: SensorType.Presence, label: 'Presence' }] : []),
    { kind: 'battery', type: SensorType.Battery, label: 'Battery' },
  ];
}

function hubChannels(config: ProtectHubConfig): Channel[] {
  if (!config.isAlarmHub) return [];
  const inputs = Object.entries(config.alarmHub?.input ?? {}).flatMap(([channel, input]) => {
    const emergency = channel === HUB_EMERGENCY_CHANNEL;
    const type = emergency ? SensorType.Button : input.enable === 'on' ? HUB_INPUT_TYPES[input.inputType ?? ''] : undefined;
    const label = input.name ?? (emergency ? 'Emergency Button' : `Input ${Number(channel) + 1}`);
    return type ? [{ kind: 'input', channel: Number(channel), type, label }] : [];
  });
  return [...inputs, { kind: 'tamper', type: SensorType.Tamper, label: 'Tamper' }, { kind: 'problem', type: SensorType.Problem, label: 'Line Fault' }];
}

function channelState(device: ProtectDevice, { kind, channel }: ChannelAddress): ChannelState {
  switch (device.modelKey) {
    case 'sensor':
      return sensorState(device.config, kind);
    case 'relay':
      return device.config.inputs.find((input) => input.id === channel)?.state === 'on';
    case 'linkstation':
      return hubState(device.config, kind, channel);
    case 'fob':
      return kind === 'presence' ? device.config.awayState === FOB_HOME : undefined;
    default:
      return undefined;
  }
}

function sensorState(config: ProtectSensorConfig, kind: string): ChannelState {
  switch (kind) {
    case 'contact':
      return Boolean(config.isOpened);
    case 'motion':
      return config.isMotionDetected;
    case 'temperature':
      return config.stats?.temperature?.value ?? config.airQuality?.temperature?.value ?? undefined;
    case 'heat':
      return temperatureStatus(config) === 'high';
    case 'cold':
      return temperatureStatus(config) === 'low';
    case 'humidity':
      return config.stats?.humidity?.value ?? config.airQuality?.humidity?.value ?? undefined;
    case 'illuminance':
      return config.stats?.light?.value ?? undefined;
    case 'carbonDioxide':
      return config.airQuality?.co2?.value ?? undefined;
    case 'leak':
      return Boolean(config.leakDetectedAt);
    case 'externalLeak':
      return Boolean(config.externalLeakDetectedAt);
    case 'tamper':
      return Boolean(config.tamperingDetectedAt);
    case 'smoke':
      return Boolean(config.smokeAlarmTriggeredAt);
    case 'carbonMonoxide':
      return Boolean(config.coAlarmTriggeredAt);
    case 'glassBreak':
      return Boolean(config.glassBreakTriggeredAt);
    case 'problem': {
      const status = config.smokeStatus;
      return Boolean(status && (status.smokeSensorFault || status.coSensorFault || status.endOfLife || status.cleanSmokeSensor));
    }
  }
}

function temperatureStatus(config: ProtectSensorConfig): string | undefined {
  return (config.stats?.temperature ?? config.airQuality?.temperature)?.status;
}

function hubState(config: ProtectHubConfig, kind: string, channel?: number): ChannelState {
  const inputs = config.alarmHub?.input ?? {};
  if (kind === 'tamper') return config.alarmHub?.cover?.status === 'open';
  if (kind === 'problem') return Object.values(inputs).some((input) => input.enable === 'on' && HUB_INPUT_FAULTS.includes(input.status ?? ''));
  return inputs[String(channel)]?.status === 'alarm';
}
