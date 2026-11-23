import {
  ChimeCapability,
  ChimeControl,
  ChimeProperty,
  DisplayCapability,
  DisplayControl,
  DisplayProperty,
  LightCapability,
  LightControl,
  SecuritySystem,
  SecuritySystemProperty,
  SecuritySystemState,
  SirenCapability,
  SirenControl,
  SwitchControl,
} from '@camera.ui/sdk';

import { clamp, run } from './utils.js';

import type { JsonSchema, LoggerService, SensorOptions } from '@camera.ui/sdk';
import type {
  Camera,
  DeepPartial,
  ProtectCameraLcdMessageConfig,
  ProtectChimeConfig,
  ProtectLightConfig,
  ProtectRelayConfig,
  ProtectResponse,
  ProtectRingtoneConfig,
  ProtectSirenConfig,
} from 'unifi-protect';
import type { ProtectDevice } from './channels.js';
import type { HttpMethod } from './console.js';
import type { ProtectArmMode, ProtectArmProfile, ProtectSpeakerConfig } from './types.js';

export type ProtectApi = (path: string, method: HttpMethod, payload?: object) => Promise<ProtectResponse>;

export interface ControlContext {
  api: ProtectApi;
  logger: LoggerService;
  ringtones(): readonly ProtectRingtoneConfig[];
}

export interface LcdPreset {
  type: string;
  text: string;
}

interface SirenStorage {
  duration?: string;
}

interface AlarmStorage {
  awayProfile?: string;
  homeProfile?: string;
  nightProfile?: string;
}

const LED_LEVELS = 6;
// the only durations protect's play endpoint takes
const SIREN_DURATIONS = ['5', '10', '20', '30'];
const DEFAULT_SIREN_DURATION = '30';
// protect caps its own default message at 30, the api would take 40
const LCD_MAX_LENGTH = 30;
const CUSTOM_MESSAGE = 'CUSTOM_MESSAGE';

const ARM_MODES = [
  { state: SecuritySystemState.AwayArm, key: 'awayProfile', title: 'Away', match: /away/i },
  { state: SecuritySystemState.StayArm, key: 'homeProfile', title: 'Home', match: /home|stay/i },
  { state: SecuritySystemState.NightArm, key: 'nightProfile', title: 'Night', match: /night/i },
] as const;

type ArmMode = (typeof ARM_MODES)[number];

export class ProtectLight extends LightControl {
  constructor(
    private readonly context: ControlContext,
    private readonly lightId: string,
    name: string,
    options: SensorOptions,
  ) {
    super(name, options);
    this.capabilities = [LightCapability.Brightness];
  }

  public sync(config: ProtectLightConfig): void {
    if (config.isLightOn) super.setOn();
    else super.setOff();
    super.setBrightness(Math.round(((config.lightDeviceSettings.ledLevel - 1) / (LED_LEVELS - 1)) * 100));
  }

  override async setOn(): Promise<void> {
    if (await this.patch('turn on', { lightOnSettings: { isLedForceOn: true } })) await super.setOn();
  }

  override async setOff(): Promise<void> {
    if (await this.patch('turn off', { lightOnSettings: { isLedForceOn: false } })) await super.setOff();
  }

  override async setBrightness(value: number): Promise<void> {
    const ledLevel = 1 + Math.round((clamp(value, 0, 100) / 100) * (LED_LEVELS - 1));
    if (await this.patch('dim', { lightDeviceSettings: { ledLevel } })) await super.setBrightness(value);
  }

  private patch(action: string, payload: object): Promise<boolean> {
    return run(this.context.logger, `${action} ${this.displayName}`, () => this.context.api(`/api/lights/${this.lightId}`, 'PATCH', payload));
  }
}

export class ProtectRelayOutput extends SwitchControl {
  private config?: ProtectRelayConfig;

  constructor(
    private readonly context: ControlContext,
    private readonly relayId: string,
    private readonly outputId: number,
    name: string,
    options: SensorOptions,
  ) {
    super(name, options);
  }

  public sync(config: ProtectRelayConfig): void {
    this.config = config;
    if (this.output()?.state === 'on') super.setOn();
    else super.setOff();
  }

  override async setOn(): Promise<void> {
    await this.switchTo(true);
  }

  override async setOff(): Promise<void> {
    await this.switchTo(false);
  }

  private async switchTo(on: boolean): Promise<void> {
    const output = this.output();
    if (!output) return;
    // protect only toggles an output, one with a pulse switches on and back off by itself
    const pulse = (output.pulseDuration ?? 0) > 0;
    const toggle = on ? pulse || output.state !== 'on' : !pulse && output.state === 'on';
    const path = `/api/relays/${this.relayId}/outputs/${this.outputId}/activate`;
    if (toggle && !(await run(this.context.logger, `switch ${this.displayName}`, () => this.context.api(path, 'POST')))) return;
    if (on) await super.setOn();
    else if (!pulse) await super.setOff();
  }

  private output(): ProtectRelayConfig['outputs'][number] | undefined {
    return this.config?.outputs.find((output) => output.id === this.outputId);
  }
}

export class ProtectStatusLight extends SwitchControl {
  private modelKey?: ProtectDevice['modelKey'];

  constructor(
    private readonly context: ControlContext,
    private readonly deviceId: string,
    name: string,
    options: SensorOptions,
  ) {
    super(name, options);
  }

  public sync(device: ProtectDevice): void {
    this.modelKey = device.modelKey;
    if (statusLightOn(device)) super.setOn();
    else super.setOff();
  }

  override async setOn(): Promise<void> {
    await this.switchTo(true);
  }

  override async setOff(): Promise<void> {
    await this.switchTo(false);
  }

  private async switchTo(on: boolean): Promise<void> {
    if (!this.modelKey) return;
    const payload = this.modelKey === 'light' ? { lightDeviceSettings: { isIndicatorEnabled: on } } : { ledSettings: { isEnabled: on } };
    const path = `/api/${this.modelKey}s/${this.deviceId}`;
    if (!(await run(this.context.logger, `switch ${this.displayName}`, () => this.context.api(path, 'PATCH', payload)))) return;
    if (on) await super.setOn();
    else await super.setOff();
  }
}

export class ProtectSiren extends SirenControl<SirenStorage> {
  constructor(
    private readonly context: ControlContext,
    private readonly sirenId: string,
    name: string,
    options: SensorOptions,
  ) {
    super(name, options);
    this.capabilities = [SirenCapability.Volume];
  }

  override get storageSchema(): JsonSchema[] {
    return [
      {
        type: 'string',
        key: 'duration',
        title: 'Duration',
        description: 'How long the siren sounds when camera.ui turns it on.',
        enum: SIREN_DURATIONS,
        enumLabels: Object.fromEntries(SIREN_DURATIONS.map((seconds) => [seconds, `${seconds} s`])),
        defaultValue: DEFAULT_SIREN_DURATION,
        required: false,
        store: true,
      },
    ];
  }

  public sync(config: ProtectSirenConfig): void {
    if (config.sirenStatus.isActive) super.setActive();
    else super.setInactive();
    super.setVolume(config.volume);
  }

  override async setActive(): Promise<void> {
    const duration = Number(this.storage.values.duration ?? DEFAULT_SIREN_DURATION);
    const played = await run(this.context.logger, `sound ${this.displayName}`, () =>
      this.context.api(`/integration/v1/sirens/${this.sirenId}/play`, 'POST', { duration }),
    );
    if (played) await super.setActive();
  }

  override async setInactive(): Promise<void> {
    const stopped = await run(this.context.logger, `stop ${this.displayName}`, () => this.context.api(`/api/sirens/${this.sirenId}/stop`, 'POST'));
    if (stopped) await super.setInactive();
  }

  override async setVolume(value: number): Promise<void> {
    const volume = Math.round(clamp(value, 1, 100));
    const set = await run(this.context.logger, `set the volume of ${this.displayName}`, () => this.context.api(`/api/sirens/${this.sirenId}`, 'PATCH', { volume }));
    if (set) await super.setVolume(volume);
  }
}

abstract class ProtectRingtonePlayer extends ChimeControl {
  constructor(
    protected readonly context: ControlContext,
    name: string,
    options: SensorOptions,
  ) {
    super(name, options);
    this.capabilities = [ChimeCapability.Volume, ChimeCapability.Repeat];
  }

  protected syncTones(ringtones: readonly ProtectRingtoneConfig[]): void {
    this.setPropertySpec(ChimeProperty.Tone, { choices: ringtones.map(({ id, name }) => ({ value: id, label: name })) });
    if (!ringtones.some((ringtone) => ringtone.id === this.tone)) super.setTone((ringtones.find((ringtone) => ringtone.isDefault) ?? ringtones[0])?.id ?? '');
  }
}

export class ProtectChime extends ProtectRingtonePlayer {
  constructor(
    context: ControlContext,
    private readonly chimeId: string,
    name: string,
    options: SensorOptions,
  ) {
    super(context, name, options);
  }

  public sync(config: ProtectChimeConfig): void {
    this.syncTones(this.context.ringtones());
    super.setVolume(config.volume);
    super.setRepeat(config.repeatTimes);
  }

  override async play(): Promise<void> {
    const payload = { ...(this.tone && { ringtoneId: this.tone }), volume: this.volume, repeatTimes: this.repeat };
    const played = await run(this.context.logger, `play ${this.displayName}`, () => this.context.api(`/api/chimes/${this.chimeId}/play-speaker`, 'POST', payload));
    if (played) await super.play();
  }

  override async setVolume(value: number): Promise<void> {
    const volume = Math.round(clamp(value, 0, 100));
    if (await this.patch('set the volume of', { volume })) await super.setVolume(volume);
  }

  override async setRepeat(value: number): Promise<void> {
    const repeatTimes = Math.round(clamp(value, 1, 10));
    if (await this.patch('set the repeats of', { repeatTimes })) await super.setRepeat(repeatTimes);
  }

  private patch(action: string, payload: object): Promise<boolean> {
    return run(this.context.logger, `${action} ${this.displayName}`, () => this.context.api(`/api/chimes/${this.chimeId}`, 'PATCH', payload));
  }
}

export class ProtectSpeaker extends ProtectRingtonePlayer {
  constructor(
    context: ControlContext,
    private readonly speakerId: string,
    name: string,
    options: SensorOptions,
  ) {
    super(context, name, options);
  }

  public sync(config: ProtectSpeakerConfig): void {
    const audioList = config.audioList ?? [];
    this.syncTones(this.context.ringtones().filter((ringtone) => audioList.includes(ringtone.id)));
    super.setVolume(config.volume);
  }

  override async play(): Promise<void> {
    if (!this.tone) {
      this.context.logger.warn(`${this.displayName} has no ringtone to play, add one to the speaker in UniFi Protect`);
      return;
    }
    const payload = { ringtoneId: this.tone, repeat: this.repeat };
    const played = await run(this.context.logger, `play ${this.displayName}`, () => this.context.api(`/api/speakers/${this.speakerId}/play-audio`, 'POST', payload));
    if (played) await super.play();
  }

  override async setVolume(value: number): Promise<void> {
    const volume = Math.round(clamp(value, 0, 100));
    const set = await run(this.context.logger, `set the volume of ${this.displayName}`, () => this.context.api(`/api/speakers/${this.speakerId}`, 'PATCH', { volume }));
    if (set) await super.setVolume(volume);
  }

  override async setRepeat(value: number): Promise<void> {
    // protect keeps no repeat count for a speaker, it goes with each play
    await super.setRepeat(Math.round(clamp(value, 1, 10)));
  }
}

export class ProtectDisplay extends DisplayControl {
  private presets: LcdPreset[] = [];
  private expiry?: NodeJS.Timeout;

  constructor(
    private readonly camera: () => Camera,
    private readonly logger: LoggerService,
    name: string,
  ) {
    super(name);
    this.capabilities = [DisplayCapability.Presets, DisplayCapability.Duration];
    this.setPropertySpec(DisplayProperty.Message, { maxLength: LCD_MAX_LENGTH });
  }

  public sync(lcdMessage: DeepPartial<ProtectCameraLcdMessageConfig> | undefined, presets: LcdPreset[]): void {
    this.presets = presets.filter((preset) => preset.text);
    this.setPropertySpec(DisplayProperty.Preset, { choices: this.presets.map((preset) => ({ value: presetValue(preset), label: preset.text })) });

    clearTimeout(this.expiry);
    const { type, text, resetAt } = lcdMessage ?? {};
    const expired = typeof resetAt === 'number' && resetAt <= Date.now();
    if (!text || expired) {
      super.setMessage('');
      return;
    }
    // protect does not always say when a message ran out
    if (typeof resetAt === 'number') this.expiry = setTimeout(() => this.sync(undefined, this.presets), resetAt - Date.now());
    const preset = this.presets.find((candidate) => candidate.type === type && candidate.text === text);
    if (preset) super.setPreset(presetValue(preset));
    else super.setMessage(text);
  }

  override async setMessage(value: string): Promise<void> {
    const shown = value ? { type: CUSTOM_MESSAGE, text: value, resetAt: this.resetAt() } : { resetAt: Date.now() };
    if (await this.show(value ? 'show a message on' : 'clear', shown)) await super.setMessage(value);
  }

  override async setPreset(value: string): Promise<void> {
    const preset = this.presets.find((candidate) => presetValue(candidate) === value);
    if (value && !preset) return;
    const shown = preset ? { type: preset.type, text: preset.text, resetAt: this.resetAt() } : { resetAt: Date.now() };
    if (await this.show(preset ? 'show a message on' : 'clear', shown)) await super.setPreset(value);
  }

  protected override onStop(): void {
    clearTimeout(this.expiry);
  }

  private resetAt(): number | null {
    return this.duration > 0 ? Date.now() + this.duration * 1000 : null;
  }

  private show(action: string, lcdMessage: DeepPartial<ProtectCameraLcdMessageConfig>): Promise<boolean> {
    return run(this.logger, `${action} ${this.displayName}`, () => this.camera().update({ lcdMessage }));
  }
}

export class ProtectAlarm extends SecuritySystem<AlarmStorage> {
  private armMode: ProtectArmMode = {};

  constructor(
    private readonly context: ControlContext,
    private readonly profiles: () => ProtectArmProfile[],
    name: string,
    options: SensorOptions,
  ) {
    super(name, options);
  }

  override get storageSchema(): JsonSchema[] {
    const profiles = this.profiles();
    return ARM_MODES.map((mode) => ({
      type: 'string',
      key: mode.key,
      title: `${mode.title} Profile`,
      description: `The UniFi Protect arm profile camera.ui switches on for ${mode.title.toLowerCase()}.`,
      enum: ['', ...profiles.map((profile) => profile.id)],
      enumLabels: { '': 'None', ...Object.fromEntries(profiles.map((profile) => [profile.id, profile.name])) },
      defaultValue: guessProfile(mode, profiles) ?? '',
      required: false,
      store: true,
      onSet: async () => this.apply(),
    }));
  }

  public sync(armMode: ProtectArmMode): void {
    this.armMode = armMode;
    this.apply();
  }

  public failedToArm(): void {
    const profile = this.profiles().find((candidate) => candidate.id === this.armMode.armProfileId);
    this.context.logger.warn(`UniFi Protect did not arm ${profile?.name ?? 'the profile'}, an arm profile needs at least one alarm in UniFi Protect`);
    this.apply();
  }

  override async setTargetState(value: SecuritySystemState): Promise<void> {
    const sent = value === SecuritySystemState.Disarmed ? await this.disarm() : await this.arm(value);
    if (sent) this._writeState({ [SecuritySystemProperty.TargetState]: value });
  }

  protected override onStart(): void {
    this.apply();
  }

  private apply(): void {
    // the profile choice lives in storage, which a sensor only has once registered
    if (!this.connected) return;
    const armable = ARM_MODES.filter((mode) => this.profileFor(mode)).map((mode) => mode.state);
    this.setPropertySpec(SecuritySystemProperty.TargetState, { values: [...armable, SecuritySystemState.Disarmed] });
    const { status, armProfileId } = this.armMode;
    if (!status || status === 'disabled') {
      this._writeState({ [SecuritySystemProperty.TargetState]: SecuritySystemState.Disarmed, [SecuritySystemProperty.CurrentState]: SecuritySystemState.Disarmed });
      return;
    }
    const state = ARM_MODES.find((mode) => armProfileId && this.profileFor(mode) === armProfileId)?.state ?? SecuritySystemState.AwayArm;
    if (status === 'arming') {
      this._writeState({ [SecuritySystemProperty.TargetState]: state });
      return;
    }
    const current = status === 'breach' ? SecuritySystemState.AlarmTriggered : state;
    this._writeState({ [SecuritySystemProperty.TargetState]: state, [SecuritySystemProperty.CurrentState]: current });
  }

  private async arm(state: SecuritySystemState): Promise<boolean> {
    const mode = ARM_MODES.find((candidate) => candidate.state === state);
    const armProfileId = mode && this.profileFor(mode);
    if (!armProfileId) {
      this.context.logger.warn(`${this.displayName} has no UniFi Protect arm profile for ${mode?.title.toLowerCase() ?? 'this mode'}, choose one in its settings`);
      return false;
    }
    const active = this.isActive();
    return run(this.context.logger, `arm ${this.displayName}`, async () => {
      // protect refuses to switch profiles while armed
      if (active) await this.context.api('/api/arm/disable', 'POST');
      await this.context.api('/api/arm', 'PATCH', { armProfileId });
      await this.context.api('/api/arm/enable', 'POST');
    });
  }

  private async disarm(): Promise<boolean> {
    if (!this.isActive()) return true;
    return run(this.context.logger, `disarm ${this.displayName}`, () => this.context.api('/api/arm/disable', 'POST'));
  }

  private isActive(): boolean {
    return Boolean(this.armMode.status && this.armMode.status !== 'disabled');
  }

  private profileFor(mode: ArmMode): string | undefined {
    const stored = this.storage.values[mode.key];
    if (stored !== undefined) return stored || undefined;
    return guessProfile(mode, this.profiles());
  }
}

function statusLightOn(device: ProtectDevice): boolean {
  switch (device.modelKey) {
    case 'light':
      return device.config.lightDeviceSettings.isIndicatorEnabled;
    case 'sensor':
    case 'relay':
    case 'siren':
      return Boolean(device.config.ledSettings?.isEnabled);
    default:
      return false;
  }
}

function presetValue({ type, text }: LcdPreset): string {
  // protect's own messages have a type of their own, a custom one is told apart by its text
  return type === CUSTOM_MESSAGE ? text : type;
}

function guessProfile(mode: ArmMode, profiles: ProtectArmProfile[]): string | undefined {
  const named = profiles.find((profile) => mode.match.test(profile.name));
  if (named) return named.id;
  return mode.state === SecuritySystemState.AwayArm ? profiles[0]?.id : undefined;
}
