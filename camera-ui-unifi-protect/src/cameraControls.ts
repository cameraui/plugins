import { IlluminanceInfo, LightControl, LockControl, LockState, SwitchControl } from '@camera.ui/sdk';

import { run } from './utils.js';

import type { JsonSchema, LoggerService } from '@camera.ui/sdk';
import type { Camera, ProtectCameraConfig } from 'unifi-protect';
import type { CameraRequest } from './types.js';

interface CameraSwitchStorage {
  restore?: string;
}

export interface CameraSwitchSpec {
  isOn(config: ProtectCameraConfig): boolean;
  patch(on: boolean, restore: string | undefined): object;
  restore?(config: ProtectCameraConfig): string | undefined;
}

// protect lights it for 30 s per call, its own apps call again every 20 s
const FLASHLIGHT_PULSE_MS = 20_000;
const LUX_POLL_MS = 60_000;

// protect's own unlock time when the door names none
const RELOCK_MS = 5_000;

const CHIME_DURATION_MS = 1_000;

export const STATUS_LIGHT: CameraSwitchSpec = {
  isOn: (config) => config.ledSettings.isEnabled,
  patch: (on) => ({ ledSettings: { isEnabled: on } }),
};

export const WELCOME_LIGHT: CameraSwitchSpec = {
  isOn: (config) => config.ledSettings.welcomeLed,
  patch: (on) => ({ ledSettings: { welcomeLed: on } }),
};

export const NIGHT_VISION: CameraSwitchSpec = {
  isOn: (config) => config.ispSettings.irLedMode !== 'off',
  restore: (config) => (config.ispSettings.irLedMode !== 'off' ? config.ispSettings.irLedMode : undefined),
  patch: (on, restore) => ({ ispSettings: { irLedMode: on ? (restore ?? 'auto') : 'off' } }),
};

export const PHYSICAL_CHIME: CameraSwitchSpec = {
  isOn: (config) => config.chimeDuration > 0,
  restore: (config) => (config.chimeDuration > 0 ? String(config.chimeDuration) : undefined),
  patch: (on, restore) => ({ chimeDuration: on ? Number(restore ?? CHIME_DURATION_MS) : 0 }),
};

export class ProtectCameraSwitch extends SwitchControl<CameraSwitchStorage> {
  constructor(
    private readonly camera: () => Camera,
    private readonly logger: LoggerService,
    private readonly spec: CameraSwitchSpec,
    name: string,
  ) {
    super(name);
  }

  override get storageSchema(): JsonSchema[] {
    if (!this.spec.restore) return [];
    return [{ type: 'string', key: 'restore', title: 'Restore', description: 'The setting switching on brings back.', hidden: true, required: false, store: true }];
  }

  public sync(config: ProtectCameraConfig): void {
    const restore = this.spec.restore?.(config);
    if (restore !== undefined && this.connected && restore !== this.storage.values.restore) this.storage.setValue('restore', restore);
    if (this.spec.isOn(config)) super.setOn();
    else super.setOff();
  }

  override async setOn(): Promise<void> {
    await this.switchTo(true);
  }

  override async setOff(): Promise<void> {
    await this.switchTo(false);
  }

  private async switchTo(on: boolean): Promise<void> {
    const patch = this.spec.patch(on, this.connected ? this.storage.values.restore : undefined);
    if (!(await run(this.logger, `switch ${this.displayName}`, () => this.camera().update(patch)))) return;
    if (on) await super.setOn();
    else await super.setOff();
  }
}

export class ProtectDoorLock extends LockControl {
  private relock?: NodeJS.Timeout;
  private reported = false;
  private canLock = false;

  constructor(
    private readonly camera: () => Camera,
    private readonly request: CameraRequest,
    private readonly logger: LoggerService,
    name: string,
  ) {
    super(name);
  }

  public sync(config: ProtectCameraConfig): void {
    const door = config.accessDeviceMetadata?.doorInfo;
    this.canLock = Boolean(door?.canLock);
    // only a door of the access app reports its state
    this.reported = door?.lockState === 'locked' || door?.lockState === 'unlocked';
    if (!this.reported) return;
    clearTimeout(this.relock);
    super.setTargetState(door?.lockState === 'locked' ? LockState.Secured : LockState.Unsecured);
  }

  override async setTargetState(value: LockState): Promise<void> {
    if (value === LockState.Unsecured) await this.unlock();
    else if (value === LockState.Secured) await this.lock();
  }

  protected override onStop(): void {
    clearTimeout(this.relock);
  }

  private async unlock(): Promise<void> {
    if (!(await run(this.logger, `unlock ${this.displayName}`, () => this.camera().unlock()))) return;
    await super.setTargetState(LockState.Unsecured);
    if (this.reported) return;
    clearTimeout(this.relock);
    this.relock = setTimeout(() => super.setTargetState(LockState.Secured), RELOCK_MS);
  }

  private async lock(): Promise<void> {
    // a door that cannot lock on request locks by itself
    if (this.canLock && !(await run(this.logger, `lock ${this.displayName}`, () => this.request('/lock', 'POST')))) return;
    clearTimeout(this.relock);
    await super.setTargetState(LockState.Secured);
  }
}

export class ProtectFlashlight extends LightControl {
  private pulse?: NodeJS.Timeout;

  constructor(
    private readonly camera: () => Camera,
    private readonly logger: LoggerService,
    name: string,
  ) {
    super(name);
  }

  override async setOn(): Promise<void> {
    if (!(await this.flash())) return;
    clearInterval(this.pulse);
    this.pulse = setInterval(async () => {
      if (!(await this.flash())) await this.setOff();
    }, FLASHLIGHT_PULSE_MS);
    await super.setOn();
  }

  override async setOff(): Promise<void> {
    // protect cannot turn it off, it goes dark once the calls stop
    clearInterval(this.pulse);
    await super.setOff();
  }

  protected override onStop(): void {
    clearInterval(this.pulse);
  }

  private flash(): Promise<boolean> {
    return run(this.logger, `turn on ${this.displayName}`, () => this.camera().turnOnFlashlight());
  }
}

export class ProtectLux extends IlluminanceInfo {
  private poll?: NodeJS.Timeout;

  constructor(
    private readonly camera: () => Camera,
    private readonly logger: LoggerService,
    name: string,
  ) {
    super(name);
  }

  protected override onStart(): void {
    this.read();
    this.poll = setInterval(() => this.read(), LUX_POLL_MS);
  }

  protected override onStop(): void {
    clearInterval(this.poll);
  }

  private async read(): Promise<void> {
    try {
      const lux = await this.camera().lux();
      if (lux >= 0) this.setCurrent(lux);
    } catch (error) {
      this.logger.debug(`Could not read the light level of ${this.displayName}: ${error.message}`);
    }
  }
}
