import {
  BatteryCapability,
  BatteryInfo,
  CarbonMonoxideSensor,
  ChargingState,
  ChimeCapability,
  ChimeControl,
  ChimeProperty,
  ColdSensor,
  ContactSensor,
  DoorbellTrigger,
  FanCapability,
  FanControl,
  GlassBreakSensor,
  LeakSensor,
  LightCapability,
  LightControl,
  LockControl,
  LockState,
  MotionSensor,
  OutletControl,
  SecuritySystem,
  SecuritySystemState,
  SensorType,
  SirenControl,
  SmokeSensor,
  SwitchControl,
  TamperSensor,
  TemperatureInfo,
  ValveControl,
  ValveKind,
  ValveState,
} from '@camera.ui/sdk';

import { allAlarmStates, RingDeviceCategory, RingDeviceType } from './ring-client-api.js';

import type { DeviceInfo, LoggerService, Sensor, SensorOptions } from '@camera.ui/sdk';
import type { Location, RingChime, RingDevice, RingDeviceData, RingIntercom } from './ring-client-api.js';

export type Family = 'alarm' | 'chime' | 'intercom' | 'mode';

export interface Channel {
  kind: string;
  type: SensorType;
  label: string;
}

export interface Unit {
  family: Family;
  id: string;
  device: DeviceInfo;
  channels: Channel[];
  target: Target;
}

export interface BoundSensor {
  sensor: Sensor<any, any, any>;
  bind(target: Target): Subscription[];
}

export interface SensorContext {
  logger: LoggerService;
  polling: () => boolean;
}

export interface Subscription {
  unsubscribe(): void;
}

export type Target = RingDevice | RingChime | RingIntercom | Location;
type Send<T> = (value: T) => Promise<unknown> | void;

const CHIME_VOLUME_MAX = 11;
const CHIME_SNOOZE_MINUTES = 24 * 60;
const INTERCOM_RELOCK_MS = 5_000;
const LOW_BATTERY_LEVEL = 20;
const MODE_POLLING_MS = 20_000;
const TAMPER_KINDS = new Set(['contact', 'glassbreak', 'motion', 'leak', 'cold', 'smoke', 'co', 'temperature']);

class RingBattery extends BatteryInfo {
  constructor(name: string, options: SensorOptions) {
    super(name, options);
    this.capabilities = [BatteryCapability.LowBattery, BatteryCapability.Charging];
  }
}

class RingSwitch extends SwitchControl {
  constructor(
    name: string,
    options: SensorOptions,
    private readonly logger: LoggerService,
    private readonly send: Send<boolean>,
  ) {
    super(name, options);
  }

  override async setOn(): Promise<void> {
    if (await run(this.logger, `turn on ${this.name}`, () => this.send(true))) await super.setOn();
  }

  override async setOff(): Promise<void> {
    if (await run(this.logger, `turn off ${this.name}`, () => this.send(false))) await super.setOff();
  }

  sync(on: boolean): void {
    if (on) super.setOn();
    else super.setOff();
  }
}

class RingOutlet extends OutletControl {
  constructor(
    name: string,
    options: SensorOptions,
    private readonly logger: LoggerService,
    private readonly send: Send<boolean>,
  ) {
    super(name, options);
  }

  override async setOn(): Promise<void> {
    if (await run(this.logger, `turn on ${this.name}`, () => this.send(true))) await super.setOn();
  }

  override async setOff(): Promise<void> {
    if (await run(this.logger, `turn off ${this.name}`, () => this.send(false))) await super.setOff();
  }

  sync(on: boolean): void {
    if (on) super.setOn();
    else super.setOff();
  }
}

class RingLight extends LightControl {
  constructor(
    name: string,
    options: SensorOptions,
    private readonly logger: LoggerService,
    private readonly send: Send<boolean>,
    private readonly dim?: Send<number>,
  ) {
    super(name, options);
    if (dim) this.capabilities = [LightCapability.Brightness];
  }

  override async setOn(): Promise<void> {
    if (await run(this.logger, `turn on ${this.name}`, () => this.send(true))) await super.setOn();
  }

  override async setOff(): Promise<void> {
    if (await run(this.logger, `turn off ${this.name}`, () => this.send(false))) await super.setOff();
  }

  override async setBrightness(value: number): Promise<void> {
    const dim = this.dim;
    if (dim && (await run(this.logger, `dim ${this.name}`, () => dim(value)))) await super.setBrightness(value);
  }

  sync(on: boolean, level?: number): void {
    if (on) super.setOn();
    else super.setOff();
    if (this.dim && level !== undefined) super.setBrightness(Math.round(level * 100));
  }
}

class RingFan extends FanControl {
  constructor(
    name: string,
    options: SensorOptions,
    private readonly logger: LoggerService,
    private readonly send: Send<boolean>,
    private readonly sendSpeed: Send<number>,
  ) {
    super(name, options);
    this.capabilities = [FanCapability.Speed];
  }

  override async setOn(): Promise<void> {
    if (await run(this.logger, `turn on ${this.name}`, () => this.send(true))) await super.setOn();
  }

  override async setOff(): Promise<void> {
    if (await run(this.logger, `turn off ${this.name}`, () => this.send(false))) await super.setOff();
  }

  override async setSpeed(value: number): Promise<void> {
    if (await run(this.logger, `set the speed of ${this.name}`, () => this.sendSpeed(value))) await super.setSpeed(value);
  }

  sync(on: boolean, level?: number): void {
    if (on) super.setOn();
    else super.setOff();
    if (level !== undefined) super.setSpeed(Math.round(level * 100));
  }
}

class RingValve extends ValveControl {
  constructor(
    name: string,
    options: SensorOptions,
    private readonly logger: LoggerService,
    private readonly send: Send<boolean>,
  ) {
    super(name, options);
    this.setKind(ValveKind.Water);
  }

  override async setTargetState(value: ValveState): Promise<void> {
    const open = value === ValveState.Open;
    if (await run(this.logger, `${open ? 'open' : 'close'} ${this.name}`, () => this.send(open))) await super.setTargetState(value);
  }

  sync(open: boolean): void {
    super.setTargetState(open ? ValveState.Open : ValveState.Closed);
  }
}

class RingLock extends LockControl {
  constructor(
    name: string,
    options: SensorOptions,
    private readonly logger: LoggerService,
    private readonly send: Send<boolean>,
  ) {
    super(name, options);
  }

  override async setTargetState(value: LockState): Promise<void> {
    if (value !== LockState.Secured && value !== LockState.Unsecured) return;
    const lock = value === LockState.Secured;
    if (await run(this.logger, `${lock ? 'lock' : 'unlock'} ${this.name}`, () => this.send(lock))) await super.setTargetState(value);
  }

  sync(state: LockState): void {
    if (state === LockState.Secured || state === LockState.Unsecured) super.setTargetState(state);
    else this.setCurrentState(state);
  }
}

class RingIntercomLock extends LockControl {
  private relockTimer?: NodeJS.Timeout;

  constructor(
    name: string,
    options: SensorOptions,
    private readonly logger: LoggerService,
    private readonly unlock: () => Promise<unknown>,
  ) {
    super(name, options);
    super.setTargetState(LockState.Secured);
  }

  override async setTargetState(value: LockState): Promise<void> {
    // the intercom only opens, it locks again by itself
    if (value !== LockState.Unsecured) return;
    if (await run(this.logger, `open ${this.name}`, this.unlock)) this.markUnlocked();
  }

  markUnlocked(): void {
    clearTimeout(this.relockTimer);
    super.setTargetState(LockState.Unsecured);
    this.relockTimer = setTimeout(() => {
      super.setTargetState(LockState.Secured);
    }, INTERCOM_RELOCK_MS);
  }

  protected override onStop(): void {
    clearTimeout(this.relockTimer);
  }
}

class RingSiren extends SirenControl {
  constructor(
    name: string,
    options: SensorOptions,
    private readonly logger: LoggerService,
    private readonly send: Send<boolean>,
  ) {
    super(name, options);
  }

  override async setActive(): Promise<void> {
    if (await run(this.logger, `sound ${this.name}`, () => this.send(true))) await super.setActive();
  }

  override async setInactive(): Promise<void> {
    if (await run(this.logger, `silence ${this.name}`, () => this.send(false))) await super.setInactive();
  }

  sync(active: boolean): void {
    if (active) super.setActive();
    else super.setInactive();
  }
}

class RingSecurity extends SecuritySystem {
  constructor(
    name: string,
    options: SensorOptions,
    private readonly logger: LoggerService,
    private readonly send: Send<SecuritySystemState>,
  ) {
    super(name, options);
  }

  override async setTargetState(value: SecuritySystemState): Promise<void> {
    // ring has no night mode, it arms as home
    const state = value === SecuritySystemState.NightArm ? SecuritySystemState.StayArm : value;
    if (state === SecuritySystemState.AlarmTriggered) return;
    const action = state === SecuritySystemState.Disarmed ? 'disarm' : 'arm';
    if (await run(this.logger, `${action} ${this.name}`, () => this.send(state))) await super.setTargetState(state);
  }

  sync(target: SecuritySystemState, triggered = false): void {
    super.setTargetState(target);
    if (triggered) this.setCurrentState(SecuritySystemState.AlarmTriggered);
  }
}

class RingChimePlayer extends ChimeControl {
  constructor(
    name: string,
    options: SensorOptions,
    private readonly logger: LoggerService,
    private readonly chime: () => RingChime,
  ) {
    super(name, options);
    this.capabilities = [ChimeCapability.Volume];
    this.setPropertySpec(ChimeProperty.Tone, {
      choices: [
        { value: 'ding', label: 'Ding' },
        { value: 'motion', label: 'Motion' },
      ],
    });
    super.setTone('ding');
  }

  override async play(): Promise<void> {
    const kind = this.tone === 'motion' ? 'motion' : 'ding';
    if (await run(this.logger, `play ${this.name}`, () => this.chime().playSound(kind))) await super.play();
  }

  override async setVolume(value: number): Promise<void> {
    const volume = Math.round((value / 100) * CHIME_VOLUME_MAX);
    if (await run(this.logger, `set the volume of ${this.name}`, () => this.chime().setVolume(volume))) await super.setVolume(value);
  }

  sync(volume: number): void {
    super.setVolume(Math.round((volume / CHIME_VOLUME_MAX) * 100));
  }
}

export async function locationUnits(location: Location): Promise<Unit[]> {
  const units: Unit[] = [];
  if (await location.supportsLocationModeSwitching()) units.push(modeUnit(location));
  units.push(...location.chimes.map(chimeUnit), ...location.intercoms.map(intercomUnit));
  for (const device of await location.getDevices()) {
    const unit = alarmUnit(device);
    if (unit) units.push(unit);
  }
  return units;
}

export function createSensor(family: Family, kind: string, name: string, options: SensorOptions, context: SensorContext): BoundSensor | undefined {
  switch (family) {
    case 'alarm':
      return alarmSensor(kind, name, options, context.logger);
    case 'chime':
      return chimeSensor(kind, name, options, context.logger);
    case 'intercom':
      return intercomSensor(kind, name, options, context.logger);
    case 'mode':
      return kind === 'mode' ? modeSensor(name, options, context) : undefined;
  }
}

export async function run(logger: LoggerService, action: string, call: () => Promise<unknown> | void): Promise<boolean> {
  try {
    await call();
    return true;
  } catch (error) {
    logger.warn(`Could not ${action}: ${error instanceof Error ? error.message : error}`);
    return false;
  }
}

function modeUnit(location: Location): Unit {
  return {
    family: 'mode',
    id: location.id,
    device: { id: `location-${location.id}`, name: location.name, manufacturer: 'Ring', model: 'Location Mode' },
    channels: [channel('mode', SensorType.SecuritySystem, 'Mode')],
    target: location,
  };
}

function chimeUnit(chime: RingChime): Unit {
  const channels: Channel[] = [channel('chime', SensorType.Chime, 'Chime'), channel('snooze', SensorType.Switch, 'Snooze')];
  if (chime.data.settings.night_light_settings) channels.push(channel('nightlight', SensorType.Light, 'Nightlight'));
  return {
    family: 'chime',
    id: chime.id.toString(),
    device: {
      id: `chime-${chime.id}`,
      name: chime.name,
      manufacturer: 'Ring',
      model: chime.model,
      serialNumber: chime.data.device_id,
      firmware: firmware(chime.data.firmware_version),
    },
    channels,
    target: chime,
  };
}

function intercomUnit(intercom: RingIntercom): Unit {
  const channels: Channel[] = [channel('doorbell', SensorType.Doorbell, 'Doorbell'), channel('lock', SensorType.Lock, 'Door')];
  if (intercom.batteryLevel !== null) channels.push(channel('battery', SensorType.Battery, 'Battery'));
  return {
    family: 'intercom',
    id: intercom.id.toString(),
    device: { id: `intercom-${intercom.id}`, name: intercom.name, manufacturer: 'Ring', model: 'Intercom', serialNumber: intercom.data.device_id },
    channels,
    target: intercom,
  };
}

function alarmUnit(device: RingDevice): Unit | undefined {
  const { data } = device;
  if (data.status === 'disabled') return undefined;
  const channels = alarmChannels(device);
  if (!channels.length) return undefined;
  if (data.tamperStatus !== undefined && TAMPER_KINDS.has(channels[0].kind)) channels.push(channel('tamper', SensorType.Tamper, 'Tamper'));
  if (hasBattery(data)) channels.push(channel('battery', SensorType.Battery, 'Battery'));
  return {
    family: 'alarm',
    id: device.zid,
    device: { id: device.zid, name: data.name, manufacturer: data.manufacturerName ?? 'Ring', model: data.deviceType, serialNumber: data.serialNumber },
    channels,
    target: device,
  };
}

function alarmChannels(device: RingDevice): Channel[] {
  const { data } = device;
  const contact = channel('contact', SensorType.Contact, 'Contact');
  const motion = channel('motion', SensorType.Motion, 'Motion');
  const leak = channel('leak', SensorType.Leak, 'Leak');
  const cold = channel('cold', SensorType.Cold, 'Freeze');
  const light = channel('light', SensorType.Light, 'Light');
  const dimmer = channel('dimmer', SensorType.Light, 'Light');

  switch (data.deviceType) {
    case RingDeviceType.SecurityPanel:
      return [channel('alarm', SensorType.SecuritySystem, 'Alarm'), channel('siren', SensorType.Siren, 'Siren')];
    case RingDeviceType.ContactSensor:
    case RingDeviceType.RetrofitZone:
    case RingDeviceType.TiltSensor:
      return [contact];
    case RingDeviceType.GlassbreakSensor:
      return [channel('glassbreak', SensorType.GlassBreak, 'Glass Break')];
    case RingDeviceType.MotionSensor:
      return [motion];
    case RingDeviceType.FloodFreezeSensor:
      return [leak, cold];
    case RingDeviceType.FreezeSensor:
      return [cold];
    case RingDeviceType.WaterSensor:
      return [leak];
    case RingDeviceType.SmokeAlarm:
      return [channel('smoke', SensorType.Smoke, 'Smoke')];
    case RingDeviceType.CoAlarm:
      return [channel('co', SensorType.CarbonMonoxide, 'Carbon Monoxide')];
    case RingDeviceType.SmokeCoListener:
    case RingDeviceType.KiddeSmokeCoAlarm:
      return [channel('smoke', SensorType.Smoke, 'Smoke'), channel('co', SensorType.CarbonMonoxide, 'Carbon Monoxide')];
    case RingDeviceType.TemperatureSensor:
      return [channel('temperature', SensorType.Temperature, 'Temperature')];
    case RingDeviceType.BeamsMotionSensor:
      return hasBeamMotion(data) ? [motion] : [];
    case RingDeviceType.BeamsSwitch:
    case RingDeviceType.BeamsTransformerSwitch:
    case RingDeviceType.BeamsLightGroupSwitch:
      return hasBeamMotion(data) ? [light, motion] : [light];
    case RingDeviceType.BeamsMultiLevelSwitch:
      return hasBeamMotion(data) ? [dimmer, motion] : [dimmer];
    case RingDeviceType.MultiLevelSwitch:
      return [device.categoryId === RingDeviceCategory.Fans ? channel('fan', SensorType.Fan, 'Fan') : dimmer];
    case RingDeviceType.MultiLevelBulb:
      return [dimmer];
    case RingDeviceType.Switch:
      return [device.categoryId === RingDeviceCategory.Outlets ? channel('outlet', SensorType.Outlet, 'Outlet') : channel('switch', SensorType.Switch, 'Switch')];
    case RingDeviceType.WaterValve:
      return [channel('valve', SensorType.Valve, 'Valve')];
    case RingDeviceType.Sensor:
      return [data.name.toLowerCase().includes('motion') ? motion : contact];
  }
  if (/^lock($|\.)/.test(data.deviceType)) return [channel('lock', SensorType.Lock, 'Lock')];
  return [];
}

function alarmSensor(kind: string, name: string, options: SensorOptions, logger: LoggerService): BoundSensor | undefined {
  let device: RingDevice | undefined;
  const bound = (sensor: Sensor<any, any, any>, sync: (data: RingDeviceData, device: RingDevice) => void): BoundSensor => ({
    sensor,
    bind: (target) => {
      const current = target as RingDevice;
      device = current;
      return [current.onData.subscribe((data) => sync(data, current))];
    },
  });
  const ring = (): RingDevice => {
    if (!device) throw new Error('not connected to Ring');
    return device;
  };
  const setInfo = (v1: object) => ring().setInfo({ device: { v1 } });

  switch (kind) {
    case 'contact': {
      const sensor = new ContactSensor(name, options);
      return bound(sensor, (data) => sensor.setDetected(Boolean(data.faulted)));
    }
    case 'glassbreak': {
      const sensor = new GlassBreakSensor(name, options);
      return bound(sensor, (data) => sensor.setDetected(Boolean(data.faulted)));
    }
    case 'motion': {
      const sensor = new MotionSensor(name, options);
      return bound(sensor, (data) => sensor.reportDetections(data.motionStatus !== undefined ? data.motionStatus === 'faulted' : Boolean(data.faulted)));
    }
    case 'leak': {
      const sensor = new LeakSensor(name, options);
      return bound(sensor, (data) => sensor.setDetected(Boolean(data.flood ? data.flood.faulted : data.faulted)));
    }
    case 'cold': {
      const sensor = new ColdSensor(name, options);
      return bound(sensor, (data) => sensor.setDetected(Boolean(data.freeze ? data.freeze.faulted : data.faulted)));
    }
    case 'smoke': {
      const sensor = new SmokeSensor(name, options);
      return bound(sensor, (data) => sensor.setDetected(alarmActive(data, 'smoke')));
    }
    case 'co': {
      const sensor = new CarbonMonoxideSensor(name, options);
      return bound(sensor, (data) => sensor.setDetected(alarmActive(data, 'co')));
    }
    case 'temperature': {
      const sensor = new TemperatureInfo(name, options);
      return bound(sensor, (data) => {
        if (data.celsius !== undefined) sensor.setCurrent(data.celsius);
      });
    }
    case 'tamper': {
      const sensor = new TamperSensor(name, options);
      return bound(sensor, (data) => sensor.setDetected(data.tamperStatus === 'tamper'));
    }
    case 'battery': {
      const sensor = new RingBattery(name, options);
      return bound(sensor, (data) => {
        const level = batteryLevel(data);
        sensor.setLevel(level);
        sensor.setLow(data.batteryStatus === 'low' || level <= LOW_BATTERY_LEVEL);
        sensor.setCharging(chargingState(data));
      });
    }
    case 'lock': {
      const sensor = new RingLock(name, options, logger, (lock) => ring().sendCommand(lock ? 'lock.lock' : 'lock.unlock'));
      return bound(sensor, (data) => sensor.sync(lockState(data.locked)));
    }
    case 'switch': {
      const sensor = new RingSwitch(name, options, logger, (on) => setInfo({ on }));
      return bound(sensor, (data) => sensor.sync(Boolean(data.on)));
    }
    case 'outlet': {
      const sensor = new RingOutlet(name, options, logger, (on) => setInfo({ on }));
      return bound(sensor, (data) => sensor.sync(Boolean(data.on)));
    }
    case 'fan': {
      const sensor = new RingFan(
        name,
        options,
        logger,
        (on) => setInfo({ on }),
        (speed) => setInfo({ level: speed / 100 }),
      );
      return bound(sensor, (data) => sensor.sync(Boolean(data.on), data.level));
    }
    case 'light': {
      const sensor = new RingLight(name, options, logger, (on) => switchLight(ring(), on));
      return bound(sensor, (data) => sensor.sync(Boolean(data.on)));
    }
    case 'dimmer': {
      const sensor = new RingLight(
        name,
        options,
        logger,
        (on) => switchLight(ring(), on),
        (level) => setInfo({ level: level / 100 }),
      );
      return bound(sensor, (data) => sensor.sync(Boolean(data.on), data.level));
    }
    case 'valve': {
      const sensor = new RingValve(name, options, logger, (open) => ring().sendCommand(open ? 'valve.open' : 'valve.close'));
      return bound(sensor, (data) => sensor.sync(data.valveState === 'open'));
    }
    case 'siren': {
      const sensor = new RingSiren(name, options, logger, (active) => (active ? ring().location.soundSiren() : ring().location.silenceSiren()));
      return bound(sensor, (data) => sensor.sync(data.siren?.state === 'on'));
    }
    case 'alarm': {
      const sensor = new RingSecurity(name, options, logger, (state) => armAlarm(ring().location, state));
      return bound(sensor, (data) => sensor.sync(alarmState(data.mode), Boolean(data.alarmInfo && allAlarmStates.includes(data.alarmInfo.state))));
    }
  }
  return undefined;
}

function chimeSensor(kind: string, name: string, options: SensorOptions, logger: LoggerService): BoundSensor | undefined {
  let chime: RingChime | undefined;
  const ring = (): RingChime => {
    if (!chime) throw new Error('not connected to Ring');
    return chime;
  };
  const bound = (sensor: Sensor<any, any, any>, sync: (data: RingChime['data']) => void): BoundSensor => ({
    sensor,
    bind: (target) => {
      chime = target as RingChime;
      return [chime.onData.subscribe(sync)];
    },
  });

  switch (kind) {
    case 'chime': {
      const sensor = new RingChimePlayer(name, options, logger, ring);
      return bound(sensor, (data) => sensor.sync(data.settings.volume));
    }
    case 'snooze': {
      const sensor = new RingSwitch(name, options, logger, (on) => (on ? ring().snooze(CHIME_SNOOZE_MINUTES) : ring().clearSnooze()));
      return bound(sensor, (data) => sensor.sync(Boolean(data.do_not_disturb?.seconds_left)));
    }
    case 'nightlight': {
      const sensor = new RingLight(name, options, logger, (on) => ring().setNightlightEnabled(on));
      return bound(sensor, (data) => sensor.sync(Boolean(data.settings.night_light_settings?.light_sensor_enabled)));
    }
  }
  return undefined;
}

function intercomSensor(kind: string, name: string, options: SensorOptions, logger: LoggerService): BoundSensor | undefined {
  let intercom: RingIntercom | undefined;
  const ring = (): RingIntercom => {
    if (!intercom) throw new Error('not connected to Ring');
    return intercom;
  };

  switch (kind) {
    case 'doorbell': {
      const sensor = new DoorbellTrigger(name, options);
      return {
        sensor,
        bind: (target) => {
          intercom = target as RingIntercom;
          return [intercom.onDing.subscribe(() => sensor.trigger())];
        },
      };
    }
    case 'lock': {
      const sensor = new RingIntercomLock(name, options, logger, () => ring().unlock());
      return {
        sensor,
        bind: (target) => {
          intercom = target as RingIntercom;
          return [intercom.onUnlocked.subscribe(() => sensor.markUnlocked())];
        },
      };
    }
    case 'battery': {
      const sensor = new BatteryInfo(name, options);
      return {
        sensor,
        bind: (target) => {
          intercom = target as RingIntercom;
          return [intercom.onBatteryLevel.subscribe((level) => sensor.setLevel(level ?? 100))];
        },
      };
    }
  }
  return undefined;
}

function modeSensor(name: string, options: SensorOptions, { logger, polling }: SensorContext): BoundSensor {
  let location: Location | undefined;
  const sensor = new RingSecurity(name, options, logger, (state) => {
    if (!location) throw new Error('not connected to Ring');
    return location.setLocationMode(state === SecuritySystemState.AwayArm ? 'away' : state === SecuritySystemState.StayArm ? 'home' : 'disarmed');
  });
  return {
    sensor,
    bind: (target) => {
      const current = target as Location;
      location = current;
      const subscriptions: Subscription[] = [current.onLocationMode.subscribe((mode) => sensor.sync(modeState(mode)))];
      if (polling()) {
        const timer = setInterval(() => {
          current.getLocationMode().catch((error) => logger.debug(`Could not read the mode of ${current.name}: ${error.message}`));
        }, MODE_POLLING_MS);
        subscriptions.push({ unsubscribe: () => clearInterval(timer) });
      }
      return subscriptions;
    },
  };
}

function modeState(mode: string): SecuritySystemState {
  if (mode === 'away') return SecuritySystemState.AwayArm;
  if (mode === 'home') return SecuritySystemState.StayArm;
  return SecuritySystemState.Disarmed;
}

function switchLight(device: RingDevice, on: boolean): Promise<unknown> | void {
  const { deviceType, groupId } = device.data;
  if (deviceType === RingDeviceType.BeamsLightGroupSwitch && groupId) return device.location.setLightGroup(groupId, on);
  if (deviceType.endsWith('.beams')) return device.sendCommand('light-mode.set', on ? { lightMode: 'on' } : { lightMode: 'default' });
  return device.setInfo({ device: { v1: { on } } });
}

function armAlarm(location: Location, state: SecuritySystemState): Promise<unknown> {
  if (state === SecuritySystemState.AwayArm) return location.armAway();
  if (state === SecuritySystemState.StayArm) return location.armHome();
  return location.disarm();
}

function alarmState(mode: RingDeviceData['mode']): SecuritySystemState {
  if (mode === 'all') return SecuritySystemState.AwayArm;
  if (mode === 'some') return SecuritySystemState.StayArm;
  return SecuritySystemState.Disarmed;
}

function lockState(locked: RingDeviceData['locked']): LockState {
  if (locked === 'locked') return LockState.Secured;
  if (locked === 'unlocked') return LockState.Unsecured;
  if (locked === 'jammed') return LockState.Jammed;
  return LockState.Unknown;
}

function alarmActive(data: RingDeviceData, kind: 'smoke' | 'co'): boolean {
  const status = data[kind]?.alarmStatus ?? data.components?.[`alarm.${kind}`]?.alarmStatus ?? data.alarmStatus;
  return status === 'active';
}

function hasBeamMotion(data: RingDeviceData): boolean {
  return data.motionStatus !== undefined && data.motionSensorEnabled !== false;
}

function hasBattery(data: RingDeviceData): boolean {
  if (data.batteryStatus === 'none') return false;
  return data.batteryLevel !== undefined || data.batteryStatus !== undefined;
}

function batteryLevel({ batteryLevel, batteryStatus }: RingDeviceData): number {
  if (batteryLevel !== undefined) return batteryLevel;
  if (batteryStatus === 'full' || batteryStatus === 'charged') return 100;
  if (batteryStatus === 'ok' || batteryStatus === 'charging') return 50;
  return 0;
}

function chargingState({ batteryStatus, batteryBackup, acStatus }: RingDeviceData): ChargingState {
  if (batteryStatus === 'charging' || batteryBackup === 'charging' || (acStatus === 'ok' && batteryBackup !== 'charged')) return ChargingState.Charging;
  if (batteryStatus === 'charged' || batteryBackup === 'charged') return ChargingState.Full;
  if (batteryBackup === 'inUse' || acStatus === 'error') return ChargingState.NotCharging;
  return ChargingState.NotChargeable;
}

function channel(kind: string, type: SensorType, label: string): Channel {
  return { kind, type, label };
}

function firmware(version: string): string | undefined {
  // ring answers "Up to Date" instead of a version for some devices
  return /\d/.test(version) ? version : undefined;
}
