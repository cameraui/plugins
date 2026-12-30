import {
  AudioSensor,
  BatteryCapability,
  BatteryInfo,
  ChargingState,
  ColdSensor,
  ContactSensor,
  LeakSensor,
  LightCapability,
  LightControl,
  LockControl,
  LockState,
  MotionSensor,
  ObjectSensor,
  PTZCapability,
  PTZControl,
  SecuritySystem,
  SecuritySystemState,
  SirenControl,
  SmokeSensor,
  SwitchControl,
  TamperSensor,
  VacuumActivity,
  VacuumCapability,
  VacuumCommand,
  VacuumControl,
  VacuumProperty,
} from '@camera.ui/sdk';
import { PtzDirection, SuctionLevel, suctionLevelName } from '@mega-yfue/eufy-sdk';

import { batteryLevel, errorMessage } from './utils.js';

import type {
  LoggerService,
  ObjectDetectionLabel,
  PTZDirection,
  PTZPosition,
  PTZRelativeMove,
  SensorOptions,
  SensorPropertyChoice,
  TrackedDetection,
} from '@camera.ui/sdk';
import type { AnyDeviceEvent, Device } from '@mega-yfue/eufy-sdk';

const DETECTION_HOLD_MS = 10_000;
const SIREN_SECONDS = 30; // the alarm stops by itself after the device's own time-out
// preferred alarm type among the ones a device lists: HomeBase sound, speaker, speaker with light, light
const SIREN_TYPES = [3, 0, 2, 1];
const PTZ_STEP_INTERVAL_MS = 600;
const ALARM_HOLD_MS = 15 * 60_000;
const LOCK_SETTLE_MS = 4000; // a lock reports its new state about 1.5 s after the command
const ALARM_STOP_TYPES = new Set([0, 1, 15, 16, 17]);

const ARMING_STATES: Record<number, SecuritySystemState> = {
  0: SecuritySystemState.AwayArm,
  1: SecuritySystemState.StayArm,
  2: SecuritySystemState.AwayArm,
  3: SecuritySystemState.NightArm,
  4: SecuritySystemState.NightArm,
  5: SecuritySystemState.NightArm,
  6: SecuritySystemState.Disarmed,
  47: SecuritySystemState.AwayArm,
  63: SecuritySystemState.Disarmed,
};

const ARMING_MODES: Partial<Record<SecuritySystemState, number>> = {
  [SecuritySystemState.AwayArm]: 0,
  [SecuritySystemState.StayArm]: 1,
  [SecuritySystemState.NightArm]: 3,
  [SecuritySystemState.Disarmed]: 63,
};

const VACUUM_ACTIVITIES: Record<string, VacuumActivity> = {
  idle: VacuumActivity.Idle,
  error: VacuumActivity.Error,
  docked: VacuumActivity.Docked,
  cleaning: VacuumActivity.Cleaning,
  returning: VacuumActivity.Returning,
  paused: VacuumActivity.Paused,
};

export interface BindableSensor {
  device: Device | undefined;
  sync(): void;
}

export interface EufyLight {
  isOn: boolean | undefined;
  brightness: number | undefined;
  on: () => Promise<unknown> | undefined;
  off: () => Promise<unknown> | undefined;
  setBrightness: (value: number) => Promise<unknown> | undefined;
}

export type LightOf = (device: Device | undefined) => EufyLight | undefined;

export class EufyMotionSensor extends MotionSensor {
  private resetTimer?: NodeJS.Timeout;

  public pulse(): void {
    this.reportDetections(true);
    clearTimeout(this.resetTimer);
    this.resetTimer = setTimeout(() => this.reportDetections(false), DETECTION_HOLD_MS);
  }

  protected override onStop(): void {
    clearTimeout(this.resetTimer);
    this.resetTimer = undefined;
  }
}

export class EufyObjectSensor extends ObjectSensor {
  private readonly active = new Map<ObjectDetectionLabel, NodeJS.Timeout>();

  public pulse(label: ObjectDetectionLabel): void {
    clearTimeout(this.active.get(label));
    this.active.set(
      label,
      setTimeout(() => {
        this.active.delete(label);
        this.report();
      }, DETECTION_HOLD_MS),
    );
    this.report();
  }

  protected override onStop(): void {
    for (const timer of this.active.values()) clearTimeout(timer);
    this.active.clear();
  }

  private report(): void {
    if (this.active.size === 0) {
      this.reportDetections(false);
      return;
    }
    const detections: TrackedDetection[] = [...this.active.keys()].map((label) => ({ label, confidence: 1, box: { x: 0, y: 0, width: 1, height: 1 } }));
    this.reportDetections(true, detections);
  }
}

export class EufyAudioSensor extends AudioSensor {
  private resetTimer?: NodeJS.Timeout;

  public pulse(attribute?: string): void {
    this.reportDetections(true, [{ label: 'audio', confidence: 1, box: { x: 0, y: 0, width: 1, height: 1 }, attribute }]);
    clearTimeout(this.resetTimer);
    this.resetTimer = setTimeout(() => this.reportDetections(false), DETECTION_HOLD_MS);
  }

  protected override onStop(): void {
    clearTimeout(this.resetTimer);
    this.resetTimer = undefined;
  }
}

export class EufyBatteryInfo extends BatteryInfo implements BindableSensor {
  private lowAtLevel?: number;

  constructor(
    public device: Device | undefined,
    name = 'Eufy Battery',
    options?: SensorOptions,
  ) {
    super(name, options);
    if (device) this.capabilities = batteryCapabilities(device);
  }

  public sync(): void {
    if (!this.device) return;
    const level = batteryLevel(this.device);
    const charging = this.device?.battery?.()?.charging;
    // a standalone battery learns its device only when it binds
    const capabilities = batteryCapabilities(this.device);
    if (capabilities.join() !== this.capabilities.join()) this.capabilities = capabilities;
    if (level !== undefined) this.setLevel(level);
    if (charging !== undefined) this.setCharging(charging ? ChargingState.Charging : ChargingState.NotCharging);

    // eufy pushes the low alert but never its end, a charge or a rising level ends it
    if (this.lowAtLevel !== undefined && (charging || (level ?? 0) > this.lowAtLevel)) {
      this.lowAtLevel = undefined;
      this.setLow(false);
    }
  }

  public reportLow(): void {
    this.lowAtLevel = batteryLevel(this.device) ?? 0;
    this.setLow(true);
  }

  protected override onStart(): void {
    this.sync();
  }
}

export class EufyLightControl extends LightControl implements BindableSensor {
  constructor(
    public device: Device | undefined,
    private readonly logger: LoggerService,
    private readonly lightOf: LightOf,
    name = 'Eufy Light',
    options?: SensorOptions,
  ) {
    super(name, options);
    if (device) this.capabilities = lightCapabilities(lightOf(device));
  }

  public sync(): void {
    if (!this.device) return;
    const light = this.lightOf(this.device);
    // a light that reports over mqtt learns its brightness with its first report
    const capabilities = lightCapabilities(light);
    if (capabilities.join() !== this.capabilities.join()) this.capabilities = capabilities;
    if (light?.isOn === true) super.setOn();
    else if (light?.isOn === false) super.setOff();
    if (light?.brightness !== undefined) super.setBrightness(light.brightness);
  }

  public override async setOn(): Promise<void> {
    await runCommand(this.logger, 'turn on the light', async () => {
      await required(this.lightOf(this.device)?.on(), this.displayName);
      await super.setOn();
    });
  }

  public override async setOff(): Promise<void> {
    await runCommand(this.logger, 'turn off the light', async () => {
      await required(this.lightOf(this.device)?.off(), this.displayName);
      await super.setOff();
    });
  }

  public override async setBrightness(value: number): Promise<void> {
    const brightness = Math.max(1, Math.min(100, Math.round(value)));
    await runCommand(this.logger, 'set the light brightness', async () => {
      await required(this.lightOf(this.device)?.setBrightness(brightness), this.displayName);
      await super.setBrightness(brightness);
    });
  }

  protected override onStart(): void {
    this.sync();
  }
}

export class EufySirenControl extends SirenControl implements BindableSensor {
  private resetTimer?: NodeJS.Timeout;

  constructor(
    public device: Device | undefined,
    private readonly logger: LoggerService,
    name = 'Eufy Siren',
    options?: SensorOptions,
  ) {
    super(name, options);
  }

  public sync(): void {
    const active = this.device?.siren?.()?.active;
    if (active === true) super.setActive();
    else if (active === false) super.setInactive();
  }

  public override async setActive(): Promise<void> {
    await runCommand(this.logger, 'trigger the siren', async () => {
      const device = required(this.device, this.displayName);
      const siren = required(device.siren?.(), this.displayName);
      const types = sirenTypes(device);
      if (!siren.trigger || !types.length) throw new Error(`${this.displayName} has no siren that can be triggered`);
      await siren.trigger(types);
      await super.setActive();
      clearTimeout(this.resetTimer);
      this.resetTimer = setTimeout(() => super.setInactive(), SIREN_SECONDS * 1000);
    });
  }

  public override async setInactive(): Promise<void> {
    await runCommand(this.logger, 'stop the siren', async () => {
      const device = required(this.device, this.displayName);
      const siren = required(device.siren?.(), this.displayName);
      const types = sirenTypes(device);
      if (!siren.stop || !types.length) throw new Error(`${this.displayName} has no siren that can be stopped`);
      await siren.stop(types);
      clearTimeout(this.resetTimer);
      await super.setInactive();
    });
  }

  protected override onStart(): void {
    this.sync();
  }

  protected override onStop(): void {
    clearTimeout(this.resetTimer);
    this.resetTimer = undefined;
  }
}

export class EufyCameraSwitch extends SwitchControl implements BindableSensor {
  constructor(
    public device: Device | undefined,
    private readonly logger: LoggerService,
  ) {
    super('Eufy Camera');
  }

  public sync(): void {
    const enabled = this.device?.camera?.()?.enabled;
    if (enabled === true) super.setOn();
    else if (enabled === false) super.setOff();
  }

  public override async setOn(): Promise<void> {
    await runCommand(this.logger, 'turn on the camera', async () => {
      await required(this.device?.camera?.()?.on?.(), this.displayName);
      await super.setOn();
    });
  }

  public override async setOff(): Promise<void> {
    await runCommand(this.logger, 'turn off the camera', async () => {
      await required(this.device?.camera?.()?.off?.(), this.displayName);
      await super.setOff();
    });
  }

  protected override onStart(): void {
    this.sync();
  }
}

export class EufySecuritySystem extends SecuritySystem implements BindableSensor {
  private alarmTimer?: NodeJS.Timeout;

  constructor(
    public device: Device | undefined,
    private readonly logger: LoggerService,
    name = 'Eufy Guard Mode',
    options?: SensorOptions,
  ) {
    super(name, options);
  }

  public sync(): void {
    const mode = this.device?.arming?.()?.mode;
    const state = mode === undefined ? undefined : ARMING_STATES[mode];
    if (state === undefined) return;
    // a running alarm ends with a mode change or its stop push
    if (this.currentState === SecuritySystemState.AlarmTriggered && state === this.targetState) return;
    this.clearAlarmTimer();
    super.setTargetState(state);
  }

  public handleAlarm(event: Extract<AnyDeviceEvent, { eventName: 'alarm' }>): void {
    if (event.phase === 'delayed') return;

    const alarmType = (event as { alarm_type?: unknown }).alarm_type;
    if (event.phase === 'stopped' || (typeof alarmType === 'number' && ALARM_STOP_TYPES.has(alarmType))) {
      this.endAlarm();
      return;
    }

    this.setCurrentState(SecuritySystemState.AlarmTriggered);
    this.clearAlarmTimer();
    this.alarmTimer = setTimeout(() => this.endAlarm(), ALARM_HOLD_MS);
  }

  public override async setTargetState(value: SecuritySystemState): Promise<void> {
    const mode = ARMING_MODES[value];
    if (mode === undefined) return;
    await runCommand(this.logger, 'set the guard mode', async () => {
      await required(this.device?.arming?.()?.setMode?.(mode), this.displayName);
      this.clearAlarmTimer();
      await super.setTargetState(value);
    });
  }

  protected override onStart(): void {
    this.sync();
  }

  protected override onStop(): void {
    this.clearAlarmTimer();
  }

  private endAlarm(): void {
    this.clearAlarmTimer();
    if (this.currentState === SecuritySystemState.AlarmTriggered) this.setCurrentState(this.targetState);
  }

  private clearAlarmTimer(): void {
    clearTimeout(this.alarmTimer);
    this.alarmTimer = undefined;
  }
}

export class EufyContactSensor extends ContactSensor implements BindableSensor {
  constructor(
    public device: Device | undefined,
    name: string,
    options?: SensorOptions,
  ) {
    super(name, options);
  }

  public sync(): void {
    const open = this.device?.contact?.()?.open;
    if (open !== undefined) this.setDetected(open);
  }

  protected override onStart(): void {
    this.sync();
  }
}

export class EufyLockControl extends LockControl implements BindableSensor {
  private refreshTimer?: NodeJS.Timeout;

  constructor(
    public device: Device | undefined,
    private readonly logger: LoggerService,
    name: string,
    options?: SensorOptions,
  ) {
    super(name, options);
  }

  public sync(): void {
    this.show(this.device?.lock?.()?.locked);
  }

  public async refresh(): Promise<void> {
    const lock = this.device?.lock?.();
    if (!lock?.refreshStatus) return;
    try {
      const locked = await lock.refreshStatus();
      this.show(locked ?? this.device?.lock?.()?.locked);
    } catch (error) {
      this.logger.warn(`Could not read the state of ${this.displayName}: ${errorMessage(error)}`);
    }
  }

  public override async setTargetState(value: LockState): Promise<void> {
    if (value === LockState.Unknown) return;
    await runCommand(this.logger, value === LockState.Secured ? 'lock' : 'unlock', async () => {
      const lock = required(this.device?.lock?.(), this.displayName);
      await required(value === LockState.Secured ? lock.lock?.() : lock.unlock?.(), this.displayName);
      await super.setTargetState(value);
      // a lock that did not turn reports no new state
      clearTimeout(this.refreshTimer);
      this.refreshTimer = setTimeout(() => {
        this.refresh();
      }, LOCK_SETTLE_MS);
    });
  }

  protected override onStart(): void {
    this.sync();
  }

  protected override onStop(): void {
    clearTimeout(this.refreshTimer);
    this.refreshTimer = undefined;
  }

  private show(locked: boolean | undefined): void {
    if (locked === undefined) {
      this.setCurrentState(LockState.Unknown);
      return;
    }
    const state = locked ? LockState.Secured : LockState.Unsecured;
    if (this.targetState === state) {
      this.setCurrentState(state);
    } else {
      super.setTargetState(state);
    }
  }
}

export class EufyLeakSensor extends LeakSensor implements BindableSensor {
  constructor(
    public device: Device | undefined,
    name: string,
    options?: SensorOptions,
  ) {
    super(name, options);
  }

  public sync(): void {
    const detected = this.device?.leak?.()?.leakDetected;
    if (detected !== undefined) this.setDetected(detected);
  }

  protected override onStart(): void {
    this.sync();
  }
}

export class EufySmokeSensor extends SmokeSensor implements BindableSensor {
  constructor(
    public device: Device | undefined,
    name: string,
    options?: SensorOptions,
  ) {
    super(name, options);
  }

  public sync(): void {
    const detected = this.device?.smoke?.()?.smokeDetected;
    if (detected !== undefined) this.setDetected(detected);
  }

  protected override onStart(): void {
    this.sync();
  }
}

export class EufyColdSensor extends ColdSensor implements BindableSensor {
  constructor(
    public device: Device | undefined,
    name: string,
    options?: SensorOptions,
  ) {
    super(name, options);
  }

  public sync(): void {
    const detected = this.device?.leak?.()?.lowTemperature;
    if (detected !== undefined) this.setDetected(detected);
  }

  protected override onStart(): void {
    this.sync();
  }
}

export class EufyTamperSensor extends TamperSensor implements BindableSensor {
  constructor(
    public device: Device | undefined,
    name: string,
    options?: SensorOptions,
  ) {
    super(name, options);
  }

  public sync(): void {
    const detected = this.device?.contact?.()?.tampered;
    if (detected !== undefined) this.setDetected(detected);
  }

  protected override onStart(): void {
    this.sync();
  }
}

export class EufyVacuumControl extends VacuumControl implements BindableSensor {
  constructor(
    public device: Device | undefined,
    private readonly logger: LoggerService,
    name: string,
    options?: SensorOptions,
  ) {
    super(name, options);
  }

  public sync(): void {
    if (!this.device) return;
    this.offerCommands();
    const activity = VACUUM_ACTIVITIES[this.device?.vacuumClean?.()?.activity ?? ''];
    if (activity) this.setActivity(activity);
    const level = this.device?.suction?.()?.level;
    const fanSpeed = level === undefined ? undefined : suctionLevelName(level);
    if (fanSpeed) this._writeState({ [VacuumProperty.FanSpeed]: fanSpeed });
  }

  public override async start(): Promise<void> {
    await runCommand(this.logger, 'start the vacuum', async () => {
      const vacuum = required(this.device?.vacuumClean?.(), this.displayName);
      // a paused job carries on instead of starting over
      await required(this.activity === VacuumActivity.Paused ? vacuum.resumeCleaning?.() : vacuum.startCleaning?.(), this.displayName);
      await super.start();
    });
  }

  public override async pause(): Promise<void> {
    await runCommand(this.logger, 'pause the vacuum', async () => {
      await required(this.device?.vacuumClean?.()?.pauseCleaning?.(), this.displayName);
      await super.pause();
    });
  }

  public override async dock(): Promise<void> {
    await runCommand(this.logger, 'send the vacuum to its dock', async () => {
      await required(this.device?.vacuumClean?.()?.returnToDock?.(), this.displayName);
      await super.dock();
    });
  }

  public override async locate(): Promise<void> {
    await runCommand(this.logger, 'locate the vacuum', async () => {
      await required(this.device?.locate?.()?.locate?.(), this.displayName);
      await super.locate();
    });
  }

  public override async setFanSpeed(value: string): Promise<void> {
    await runCommand(this.logger, 'set the suction level', async () => {
      if (!Object.hasOwn(SuctionLevel, value)) throw new Error(`${value} is not a suction level`);
      const level = SuctionLevel[value as keyof typeof SuctionLevel];
      await required(this.device?.suction?.()?.setSuctionLevel?.(level), this.displayName);
      await super.setFanSpeed(value);
    });
  }

  protected override onStart(): void {
    this.sync();
  }

  private offerCommands(): void {
    const vacuum = this.device?.vacuumClean?.();
    const commands = [
      vacuum?.startCleaning && VacuumCommand.Start,
      vacuum?.pauseCleaning && VacuumCommand.Pause,
      vacuum?.returnToDock && VacuumCommand.Dock,
      this.device?.locate?.()?.locate && VacuumCommand.Locate,
    ].filter((command) => command !== undefined);
    if (commands.length) this.setPropertySpec(VacuumProperty.Command, { values: commands });

    const suction = this.device?.suction?.();
    const choices = suction?.setSuctionLevel ? suctionChoices(suction.supportedLevels) : [];
    const capabilities = choices.length ? [VacuumCapability.FanSpeed] : [];
    if (capabilities.join() !== this.capabilities.join()) this.capabilities = capabilities;
    this.setPropertySpec(VacuumProperty.FanSpeed, choices.length ? { choices } : undefined);
  }
}

export class EufyPtzControl extends PTZControl implements BindableSensor {
  private readonly presetIds = new Map<string, number>();
  private presetsRequested = false;
  private lastStepAt = 0;
  private stepping = false;
  private movingTimer?: NodeJS.Timeout;

  constructor(
    public device: Device | undefined,
    private readonly logger: LoggerService,
    private readonly batteryPowered: boolean,
    private readonly paused: () => boolean = () => false,
  ) {
    super('Eufy PTZ');
    this.capabilities = [PTZCapability.Pan, PTZCapability.Tilt, PTZCapability.RelativeMove, PTZCapability.VelocityControl];
  }

  public sync(): void {
    // the preset query opens P2P, a battery camera would wake on every start
    if (this.presetsRequested || !this.device || this.batteryPowered) return;
    this.presetsRequested = true;
    this.loadPresets();
  }

  public override async setVelocity(value: PTZDirection | undefined): Promise<void> {
    if (!value) return;
    await this.step(value.panSpeed, value.tiltSpeed, true);
  }

  public override async setRelativeMove(value: PTZRelativeMove): Promise<void> {
    await this.step(value.panDelta, value.tiltDelta, false);
  }

  public override async setTargetPreset(value: string | undefined): Promise<void> {
    if (value === undefined) return;
    const id = this.presetIds.get(value);
    if (id === undefined) throw new Error(`Unknown preset ${value}`);
    await runCommand(this.logger, `move to ${value}`, async () => {
      await required(this.device?.ptz?.(), this.displayName).preset().goto(id);
      await super.setTargetPreset(value);
    });
  }

  public override async setPosition(_value: PTZPosition): Promise<void> {}

  protected override onStop(): void {
    clearTimeout(this.movingTimer);
    this.movingTimer = undefined;
  }

  private async step(pan: number, tilt: number, throttle: boolean): Promise<void> {
    if (pan === 0 && tilt === 0) return;

    const now = Date.now();
    const interval = this.device?.sn.startsWith('T8172') && Math.max(Math.abs(pan), Math.abs(tilt)) >= 0.6 ? 430 : PTZ_STEP_INTERVAL_MS;
    if (this.paused() || this.stepping || (throttle && now - this.lastStepAt < interval)) return;
    this.lastStepAt = now;

    const direction = Math.abs(pan) >= Math.abs(tilt) ? (pan > 0 ? PtzDirection.right : PtzDirection.left) : tilt > 0 ? PtzDirection.up : PtzDirection.down;

    this.setMoving(true);
    clearTimeout(this.movingTimer);
    this.movingTimer = setTimeout(() => this.setMoving(false), PTZ_STEP_INTERVAL_MS);

    this.stepping = true;
    try {
      await runCommand(this.logger, `move the camera ${direction}`, async () => {
        await required(this.device?.ptz?.(), this.displayName).rotate(direction);
      });
    } finally {
      this.stepping = false;
    }
  }

  private async loadPresets(): Promise<void> {
    const actions = this.device?.ptz?.()?.preset();
    if (!actions?.list) return;
    try {
      const presets = await actions.list();
      this.presetIds.clear();
      for (const preset of presets) {
        if (preset.raw.enable !== 0) this.presetIds.set(`Preset ${preset.id}`, preset.id);
      }
      this.setPresets([...this.presetIds.keys()]);
      if (this.presetIds.size > 0) this.capabilities = [...this.capabilities, PTZCapability.Presets];
    } catch (error) {
      this.logger.debug(`Could not load the PTZ presets: ${errorMessage(error)}`);
    }
  }
}

async function runCommand(logger: LoggerService, action: string, fn: () => Promise<void>): Promise<void> {
  try {
    await fn();
  } catch (error) {
    logger.error(`Could not ${action}: ${errorMessage(error)}`);
    throw error;
  }
}

function sirenTypes(device: Device): number[] {
  const trigger = device
    .describe()
    .details.find((detail) => detail.capability === 'siren')
    ?.actions.find((action) => action.name === 'trigger');
  const listed = trigger?.args?.[0]?.values?.map(Number) ?? [];
  return (device.sn.startsWith('T8172') ? [0] : SIREN_TYPES).filter((type) => listed.includes(type)).slice(0, 1);
}

function required<T>(value: T | false | undefined, name: string): T {
  if (value === undefined || value === false) throw new Error(`${name} is not connected to Eufy or does not support this`);
  return value;
}

export function cameraLight(device: Device | undefined): EufyLight | undefined {
  const light = device?.light?.();
  if (!light) return undefined;
  return {
    isOn: light.isOn,
    brightness: light.brightness,
    on: () => {
      if (!light.on) throw Error('Spotlight on unsupported');
      return light.on();
    },
    off: () => {
      if (!light.off) throw Error('Spotlight off unsupported');
      return light.off();
    },
    setBrightness: (value) => light.setBrightness?.(value),
  };
}

export function smartLight(device: Device | undefined): EufyLight | undefined {
  const light = device?.smartLight?.();
  if (!light) return undefined;
  return {
    isOn: light.power,
    brightness: light.brightness,
    on: () => light.on?.(),
    off: () => light.off?.(),
    setBrightness: (value) => light.setBrightness?.(value),
  };
}

function lightCapabilities(light: EufyLight | undefined): LightCapability[] {
  return light?.brightness === undefined ? [] : [LightCapability.Brightness];
}

function suctionChoices(levels: readonly number[] | undefined): SensorPropertyChoice[] {
  return (levels ?? []).flatMap((level) => {
    const name = suctionLevelName(level);
    return name ? [{ value: name, label: name }] : [];
  });
}

function batteryCapabilities(device: Device | undefined): BatteryCapability[] {
  return device?.battery?.()?.charging === undefined ? [BatteryCapability.LowBattery] : [BatteryCapability.LowBattery, BatteryCapability.Charging];
}
