import { MediaPlayerCapability, MediaPlayerCommand, MediaPlayerProperty, MediaPlayerState, SensorType } from '@camera.ui/sdk';

import { propertySpec } from '../bridge/sensorAccessory.js';
import { Characteristic, Perms, Service } from '../hap.js';
import { followReachability, generateValidAccessoryName, writeSensor } from '../utils/utils.js';

import type { Disposable, LoggerService, MediaPlayerControlLike, SensorPropertyChoice } from '@camera.ui/sdk';
import type { Accessory, CharacteristicValue } from '../hap.js';
import type { ServiceNameStore } from '../utils/serviceNames.js';
import type { TelevisionInput, TelevisionInputs } from '../types.js';

const VOLUME_STEP = 5;
const MAX_INPUTS = 96;

const MEDIA_STATES: Partial<Record<MediaPlayerState, number>> = {
  [MediaPlayerState.Playing]: Characteristic.CurrentMediaState.PLAY,
  [MediaPlayerState.Paused]: Characteristic.CurrentMediaState.PAUSE,
  [MediaPlayerState.Buffering]: Characteristic.CurrentMediaState.LOADING,
};

const TARGET_COMMANDS: Record<number, MediaPlayerCommand> = {
  [Characteristic.TargetMediaState.PLAY]: MediaPlayerCommand.Play,
  [Characteristic.TargetMediaState.PAUSE]: MediaPlayerCommand.Pause,
  [Characteristic.TargetMediaState.STOP]: MediaPlayerCommand.Stop,
};

const TRACK_KEYS: Record<number, MediaPlayerCommand> = {
  [Characteristic.RemoteKey.NEXT_TRACK]: MediaPlayerCommand.Next,
  [Characteristic.RemoteKey.PREVIOUS_TRACK]: MediaPlayerCommand.Previous,
};

const INPUT_TYPES: [pattern: RegExp, type: number][] = [
  [/hdmi/i, Characteristic.InputSourceType.HDMI],
  [/usb/i, Characteristic.InputSourceType.USB],
  [/airplay/i, Characteristic.InputSourceType.AIRPLAY],
  [/tuner|antenna|live tv/i, Characteristic.InputSourceType.TUNER],
];

export class TelevisionServices {
  public readonly television: Service;

  private speaker?: Service;
  private speakerLayout?: string;
  private inputs: Service[] = [];
  private inputLayout?: string;
  private sources: SensorPropertyChoice[] = [];
  private inputSettings: TelevisionInputs;
  private activePerms: Perms[];
  private targetPerms: Perms[];
  private subscriptions: Disposable[];

  constructor(
    private accessory: Accessory,
    private player: MediaPlayerControlLike,
    private name: string,
    inputSettings: TelevisionInputs,
    private saveInputs: (inputs: TelevisionInputs) => void,
    private names: ServiceNameStore,
    private logger: LoggerService,
  ) {
    this.inputSettings = { ...inputSettings };
    this.television = accessory.addService(Service.Television, name);
    this.television.setPrimaryService();
    names.keep(this.television, name);
    this.television.updateCharacteristic(Characteristic.SleepDiscoveryMode, Characteristic.SleepDiscoveryMode.ALWAYS_DISCOVERABLE);

    const active = this.television.getCharacteristic(Characteristic.Active);
    this.activePerms = active.props.perms;
    active
      .onSet(async (value: CharacteristicValue) => {
        await writeSensor(logger, player, MediaPlayerProperty.On, value === Characteristic.Active.ACTIVE);
      })
      .on('change', (change) => {
        if (change.oldValue !== change.newValue) {
          logger.debug(`TV ${this.name} changed to`, change.newValue);
        }
      });

    this.television.getCharacteristic(Characteristic.ActiveIdentifier).onSet(async (identifier: CharacteristicValue) => {
      const source = this.sources.find((choice) => this.inputOf(choice).id === Number(identifier));
      if (source) await writeSensor(logger, player, MediaPlayerProperty.Source, source.value);
    });

    this.television.getCharacteristic(Characteristic.RemoteKey).onSet(async (key: CharacteristicValue) => {
      const command = this.remoteCommand(Number(key));
      if (command) await writeSensor(logger, player, MediaPlayerProperty.Command, command);
    });

    const target = this.television.getCharacteristic(Characteristic.TargetMediaState);
    this.targetPerms = target.props.perms;
    target.onSet(async (value: CharacteristicValue) => {
      const command = TARGET_COMMANDS[Number(value)];
      if (this.offers(command)) {
        await writeSensor(logger, player, MediaPlayerProperty.Command, command);
        return;
      }
      // hap stores the written value after this returns
      setTimeout(() => this.show(), 0);
    });

    this.layout();

    this.subscriptions = [
      player.onPropertyChanged.subscribe(() => this.show()),
      player.onCapabilitiesChanged.subscribe(() => this.layout()),
      player.onPropertySpecsChanged.subscribe(() => this.layout()),
      followReachability(player, () => (this.speaker ? [this.television, this.speaker] : [this.television])),
    ];
  }

  public rename(name: string): void {
    this.name = name;
    this.names.keep(this.television, name);
  }

  public dispose(): void {
    this.subscriptions.forEach((sub) => sub.dispose());
    [this.television, this.speaker, ...this.inputs].forEach((service) => service?.removeAllListeners());
  }

  private layout(): void {
    const offered = offeredCommands(this.player);
    // without power or play, pause and stop Home only shows the state
    this.television.getCharacteristic(Characteristic.Active).setProps({
      perms: this.player.hasCapability(MediaPlayerCapability.Power) ? this.activePerms : [Perms.NOTIFY, Perms.PAIRED_READ],
    });
    this.television.getCharacteristic(Characteristic.TargetMediaState).setProps({
      perms: Object.values(TARGET_COMMANDS).some((command) => offered.includes(command)) ? this.targetPerms : [Perms.NOTIFY, Perms.PAIRED_READ],
    });

    this.layoutInputs();
    this.layoutSpeaker();
    this.show();
  }

  private layoutInputs(): void {
    const choices = this.player.hasCapability(MediaPlayerCapability.Source) ? (this.player.propertySpecs[MediaPlayerProperty.Source]?.choices ?? []) : [];
    // hap takes one service per subtype, a source listed twice gets one input
    const sources = choices.filter((choice, index) => choices.findIndex((other) => other.value === choice.value) === index).slice(0, MAX_INPUTS);
    const layout = JSON.stringify(sources);
    if (layout === this.inputLayout) return;
    this.inputLayout = layout;

    this.inputs.forEach((input) => this.accessory.removeService(input));
    this.sources = sources;
    this.numberInputs(sources);
    this.inputs = sources.map((source) => this.addInput(source));
  }

  private numberInputs(sources: SensorPropertyChoice[]): void {
    // Home ties an input's name and visibility to its identifier, so a source keeps its number
    const fresh = sources.filter((source) => !this.inputSettings[String(source.value)]);
    if (!fresh.length) return;

    let id = Math.max(0, ...Object.values(this.inputSettings).map((input) => input.id));
    for (const source of fresh) this.inputSettings[String(source.value)] = { id: ++id };
    this.saveInputs(this.inputSettings);
  }

  private addInput(source: SensorPropertyChoice): Service {
    const settings = this.inputOf(source);
    const visibility = settings.hidden ? Characteristic.CurrentVisibilityState.HIDDEN : Characteristic.CurrentVisibilityState.SHOWN;
    const input = this.accessory.addService(Service.InputSource, generateValidAccessoryName(`${this.name} ${source.label}`), `source:${source.value}`);
    input.updateCharacteristic(Characteristic.Identifier, settings.id);
    input.updateCharacteristic(Characteristic.IsConfigured, Characteristic.IsConfigured.CONFIGURED);
    input.updateCharacteristic(Characteristic.CurrentVisibilityState, visibility);
    input.updateCharacteristic(Characteristic.InputSourceType, inputType(source));
    input
      .getCharacteristic(Characteristic.ConfiguredName)
      .updateValue(settings.name ?? source.label)
      .onSet((name: CharacteristicValue) => {
        this.updateInput(source, { name: name === source.label ? undefined : (name as string) });
      });
    input
      .getCharacteristic(Characteristic.TargetVisibilityState)
      .updateValue(visibility)
      .onSet((target: CharacteristicValue) => {
        input.updateCharacteristic(Characteristic.CurrentVisibilityState, target);
        this.updateInput(source, { hidden: target === Characteristic.TargetVisibilityState.HIDDEN });
      });
    this.television.addLinkedService(input);
    return input;
  }

  private inputOf(source: SensorPropertyChoice): TelevisionInput {
    return this.inputSettings[String(source.value)];
  }

  private updateInput(source: SensorPropertyChoice, change: Partial<TelevisionInput>): void {
    this.inputSettings[String(source.value)] = { ...this.inputOf(source), ...change };
    this.saveInputs(this.inputSettings);
  }

  private layoutSpeaker(): void {
    const volume = this.player.hasCapability(MediaPlayerCapability.Volume);
    const mute = this.player.hasCapability(MediaPlayerCapability.Mute);
    const layout = JSON.stringify({ volume, mute });
    if (layout === this.speakerLayout) return;
    this.speakerLayout = layout;

    if (this.speaker) this.accessory.removeService(this.speaker);
    this.speaker = volume || mute ? this.addSpeaker(volume, mute) : undefined;
  }

  private addSpeaker(volume: boolean, mute: boolean): Service {
    const speaker = this.accessory.addService(Service.TelevisionSpeaker, generateValidAccessoryName(`${this.name} Speaker`));
    const muted = speaker.getCharacteristic(Characteristic.Mute);
    if (mute) {
      muted.onSet(async (value: CharacteristicValue) => {
        await writeSensor(this.logger, this.player, MediaPlayerProperty.Muted, Boolean(value));
      });
    } else {
      muted.setProps({ perms: [Perms.NOTIFY, Perms.PAIRED_READ] });
    }

    speaker.updateCharacteristic(Characteristic.VolumeControlType, volume ? Characteristic.VolumeControlType.ABSOLUTE : Characteristic.VolumeControlType.NONE);
    if (volume) {
      speaker.getCharacteristic(Characteristic.Volume).onSet(async (value: CharacteristicValue) => {
        await writeSensor(this.logger, this.player, MediaPlayerProperty.Volume, value);
      });
      speaker.getCharacteristic(Characteristic.VolumeSelector).onSet(async (direction: CharacteristicValue) => {
        const step = direction === Characteristic.VolumeSelector.INCREMENT ? VOLUME_STEP : -VOLUME_STEP;
        const current = this.player.getValue(MediaPlayerProperty.Volume) ?? 0;
        await writeSensor(this.logger, this.player, MediaPlayerProperty.Volume, Math.min(100, Math.max(0, current + step)));
      });
    }

    this.television.addLinkedService(speaker);
    return speaker;
  }

  private show(): void {
    const state = this.player.getValue(MediaPlayerProperty.State);
    const on = this.player.getValue(MediaPlayerProperty.On) ?? (state !== undefined && state !== MediaPlayerState.Off);
    const source = this.player.getValue(MediaPlayerProperty.Source);

    this.television.updateCharacteristic(Characteristic.Active, on ? Characteristic.Active.ACTIVE : Characteristic.Active.INACTIVE);
    const active = this.sources.find((choice) => String(choice.value) === source);
    this.television.updateCharacteristic(Characteristic.ActiveIdentifier, active ? this.inputOf(active).id : 0);
    this.television.updateCharacteristic(Characteristic.CurrentMediaState, (state && MEDIA_STATES[state]) ?? Characteristic.CurrentMediaState.STOP);
    this.television.updateCharacteristic(
      Characteristic.TargetMediaState,
      isPlaying(state)
        ? Characteristic.TargetMediaState.PLAY
        : state === MediaPlayerState.Paused
          ? Characteristic.TargetMediaState.PAUSE
          : Characteristic.TargetMediaState.STOP,
    );

    if (!this.speaker) return;
    this.speaker.updateCharacteristic(Characteristic.Mute, this.player.getValue(MediaPlayerProperty.Muted) ?? false);
    const volume = this.player.getValue(MediaPlayerProperty.Volume);
    if (typeof volume === 'number' && this.speaker.testCharacteristic(Characteristic.Volume)) {
      this.speaker.updateCharacteristic(Characteristic.Volume, volume);
    }
  }

  private remoteCommand(key: number): MediaPlayerCommand | undefined {
    const playing = isPlaying(this.player.getValue(MediaPlayerProperty.State));
    const command = key === Characteristic.RemoteKey.PLAY_PAUSE ? (playing ? MediaPlayerCommand.Pause : MediaPlayerCommand.Play) : TRACK_KEYS[key];
    return this.offers(command) ? command : undefined;
  }

  private offers(command: MediaPlayerCommand | undefined): command is MediaPlayerCommand {
    return command !== undefined && offeredCommands(this.player).includes(command);
  }
}

function offeredCommands(player: MediaPlayerControlLike): unknown[] {
  return Object.values(propertySpec(SensorType.MediaPlayer, player.propertySpecs, MediaPlayerProperty.Command)?.values ?? {});
}

function isPlaying(state: MediaPlayerState | undefined): boolean {
  return state === MediaPlayerState.Playing || state === MediaPlayerState.Buffering;
}

function inputType(source: SensorPropertyChoice): number {
  const name = `${source.value} ${source.label}`;
  return INPUT_TYPES.find(([pattern]) => pattern.test(name))?.[1] ?? Characteristic.InputSourceType.OTHER;
}
