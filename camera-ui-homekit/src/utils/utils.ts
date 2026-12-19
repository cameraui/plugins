import { Disposable, SensorType } from '@camera.ui/sdk';
import { networkInterfaces } from 'node:os';

import { AccessoryEventTypes, Characteristic, HAPStatus, HapStatusError, HDSProtocolSpecificErrorReason, Perms } from '../hap.js';

import type {
  AirPurifierControlLike,
  AudioStreamInfo,
  BatteryInfoLike,
  CameraAspectRatio,
  CameraDevice,
  CameraDeviceSource,
  CameraPrivacy,
  CoverControlLike,
  DeviceStorage,
  DoorbellTriggerLike,
  HumidifierControlLike,
  LawnMowerControlLike,
  LightControlLike,
  LoggerService,
  MediaPlayerControlLike,
  MotionSensorLike,
  PluginAssignments,
  SensorLike,
  SirenControlLike,
  StreamingRole,
  ThermostatControlLike,
  VacuumControlLike,
  ValveControlLike,
  VideoCodec,
  VideoStreamInfo,
  WaterHeaterControlLike,
} from '@camera.ui/sdk';
import type { TierSize } from '../camera/tierStreams.js';
import type { Accessory, H264Level, H264Profile, Service } from '../hap.js';
import type { CameraStorageValues, Transcoding, TranscodingKey } from '../types.js';

export const TRANSCODING_KEYS: Record<StreamingRole, TranscodingKey> = {
  'high-resolution': 'transcodingHigh',
  'mid-resolution': 'transcodingMid',
  'low-resolution': 'transcodingLow',
};

const NAME_LENGTH = 64;
const PUBLISHED_NAME_BYTES = 58;
const PUBLISH_WAIT = 10_000;

export interface RecordingRequest {
  audio: {
    codec: string;
    sampleRate: string;
    channels?: number;
    bitrate: number;
  };
  video: {
    width: number;
    height: number;
    fps: number;
    max_bit_rate: number;
    iFrameInterval: number;
    profile: H264Profile;
    level: H264Level;
  };
}

export interface PrecheckStreamInfo {
  audioStream: AudioStreamInfo[];
  videoStream: VideoStreamInfo[];
  talkbackStream?: AudioStreamInfo;
  isH264: boolean | null;
}

export class Subscribed {
  private readonly subscriptions: Disposable[] = [];
  private readonly additionalSubscriptions: Disposable[] = [];

  public addSubscriptions(...subscriptions: Disposable[]): void {
    this.subscriptions.push(...subscriptions);
  }

  public addAdditionalSubscriptions(...subscriptions: Disposable[]): void {
    this.additionalSubscriptions.push(...subscriptions);
  }

  protected unsubscribe(): void {
    this.subscriptions.forEach((subscription) => subscription.dispose());
  }

  protected unsubscribeAdditional(): void {
    this.additionalSubscriptions.forEach((subscription) => subscription.dispose());
  }
}

const LABEL_CHARACTERISTICS = new Set([Characteristic.Name.UUID, Characteristic.ConfiguredName.UUID, Characteristic.ProgrammableSwitchEvent.UUID]);

export function followReachability(sensor: SensorLike, services: () => readonly Service[]): Disposable {
  const faulted = new Set<Characteristic>();
  const show = (): void => {
    if (sensor.connected && sensor.sourceState !== 'unavailable' && sensor.sourceState !== 'removed') {
      // the held value clears the fault
      for (const characteristic of faulted) characteristic.updateValue(characteristic.value);
      faulted.clear();
      return;
    }
    for (const service of services()) {
      for (const characteristic of service.characteristics) {
        if (LABEL_CHARACTERISTICS.has(characteristic.UUID) || !characteristic.props.perms.includes(Perms.PAIRED_READ)) continue;
        // a read then answers "No Response" in the Home app
        characteristic.updateValue(new HapStatusError(HAPStatus.SERVICE_COMMUNICATION_FAILURE));
        faulted.add(characteristic);
      }
    }
  };
  show();
  const subscriptions = [sensor.onConnectedChanged.subscribe(show), sensor.onSourceStateChanged.subscribe(show), sensor.onPropertyChanged.subscribe(show)];
  return new Disposable(() => subscriptions.forEach((subscription) => subscription.dispose()));
}

export async function writeSensor(logger: LoggerService, sensor: SensorLike, property: string, value: unknown): Promise<void> {
  try {
    await sensor.updateValue(property, value);
  } catch (error) {
    // a plain error makes hap log its stack, the status alone shows "No Response" in the Home app
    logger.warn(`Could not set ${property} on ${sensor.displayName}: ${error instanceof Error ? error.message : String(error)}`);
    throw new HapStatusError(HAPStatus.SERVICE_COMMUNICATION_FAILURE);
  }
}

export function filterBindAddresses(addresses: string[], logger: LoggerService): string[] {
  const local = new Set<string>();
  const found: string[] = [];
  for (const infos of Object.values(networkInterfaces())) {
    for (const info of infos ?? []) {
      local.add(info.address);
      if (!info.internal && !info.address.startsWith('fe80:')) found.push(info.address);
    }
  }

  const usable = addresses.filter((address) => local.has(address));
  const dropped = addresses.filter((address) => !local.has(address));
  if (dropped.length) {
    logger.warn(`Ignoring configured server address(es) not present on this machine: ${dropped.join(', ')} (found: ${found.join(', ') || 'none'})`);
  }
  return usable;
}

export function showSetupCodeWhileUnpaired(accessory: Accessory, logger: LoggerService, name: string, pin: string): void {
  const show = () => logger.log(`Not paired, add ${name} in the Home app with setup code ${pin}`);
  accessory.on(AccessoryEventTypes.LISTENING, () => {
    if (!accessory._accessoryInfo?.paired()) show();
  });
  accessory.on(AccessoryEventTypes.UNPAIRED, show);
}

export async function waitForPublish(...publishes: (Promise<unknown> | undefined)[]): Promise<void> {
  let timer: NodeJS.Timeout | undefined;
  const timeout = new Promise<void>((resolve) => (timer = setTimeout(resolve, PUBLISH_WAIT)));
  await Promise.race([Promise.allSettled(publishes.filter((publish) => publish !== undefined)), timeout]);
  clearTimeout(timer);
}

export async function followInstance(storage: DeviceStorage<{ seenInstanceId?: string }>, instanceId: string | undefined, renew: () => Promise<void>): Promise<void> {
  const seen = storage.values.seenInstanceId;
  if (!instanceId || seen === instanceId) {
    return;
  }

  if (seen) {
    await renew();
  }
  await storage.setInternalValue('seenInstanceId', instanceId);
}

export function transcodingOf(camera: CameraDevice, storage: CameraStorageValues, source: CameraDeviceSource): Transcoding {
  const transcoding = storage[TRANSCODING_KEYS[source.role as StreamingRole]];
  return transcoding === 'never' && source._id === camera.streamSource._id ? 'when-needed' : transcoding;
}

export function forcesTranscode(transcoding: Transcoding): boolean {
  return transcoding === 'always' || transcoding === 'as-requested';
}

export function transcodes(camera: CameraDevice, storage: CameraStorageValues, source: CameraDeviceSource, codec: VideoCodec): boolean {
  return forcesTranscode(transcodingOf(camera, storage, source)) || !playsAsIs(source, codec);
}

export function offersSource(camera: CameraDevice, storage: CameraStorageValues, source: CameraDeviceSource, codec: VideoCodec): boolean {
  return transcodingOf(camera, storage, source) !== 'never' || playsAsIs(source, codec);
}

function playsAsIs(source: CameraDeviceSource, codec: VideoCodec): boolean {
  return !source.videoCodec || source.videoCodec === codec;
}

export function generateValidAccessoryName(input = ''): string {
  let safeName = trimSpecialChars(input.trim());

  safeName = safeName.replace(/[^\p{L}\p{N} ']/gu, ' ');

  safeName = safeName.replace(/\s+/g, ' ');

  safeName = shownName(safeName);

  safeName = trimSpecialChars(safeName);

  const isValid = safeName.length >= 2 && /^[\p{L}\p{N}][\p{L}\p{N} ']*[\p{L}\p{N}]$/u.test(safeName);

  if (!isValid) {
    return 'Default Camera';
  }

  return safeName;
}

export function getDurationSeconds(start: number) {
  return (Date.now() - start) / 1000;
}

export function getHdsReason(reason?: HDSProtocolSpecificErrorReason): string {
  switch (reason) {
    case HDSProtocolSpecificErrorReason.BAD_DATA:
      return 'Bad Data';
    case HDSProtocolSpecificErrorReason.BUSY:
      return 'Busy';
    case HDSProtocolSpecificErrorReason.CANCELLED:
      return 'Cancelled';
    case HDSProtocolSpecificErrorReason.INVALID_CONFIGURATION:
      return 'Invalid Configuration';
    case HDSProtocolSpecificErrorReason.NORMAL:
      return 'Normal';
    case HDSProtocolSpecificErrorReason.NOT_ALLOWED:
      return 'Not Allowed';
    case HDSProtocolSpecificErrorReason.PROTOCOL_ERROR:
      return 'Protocol Error';
    case HDSProtocolSpecificErrorReason.TIMEOUT:
      return 'Timeout';
    case HDSProtocolSpecificErrorReason.UNEXPECTED_FAILURE:
      return 'Unexpected Failure';
    case HDSProtocolSpecificErrorReason.UNSUPPORTED:
      return 'Unsupported';
    default:
      return 'Unknown';
  }
}

export function heightForAspectRatio(width: number, aspectRatio: CameraAspectRatio): number {
  const [w, h] = aspectRatio.split(':').map(Number);
  return Math.round((width * h) / w / 2) * 2;
}

export function sizeForAspectRatio({ width, height }: TierSize, aspectRatio: CameraAspectRatio): TierSize {
  const [w, h] = aspectRatio.split(':').map(Number);
  if (width * h > height * w) {
    return { width: Math.round((height * w) / h / 2) * 2, height };
  }
  return { width, height: heightForAspectRatio(width, aspectRatio) };
}

export function isAirPurifierControl(obj: any): obj is AirPurifierControlLike {
  return obj && typeof obj === 'object' && 'type' in obj && obj.type === SensorType.AirPurifier;
}

export function isSensorInUse(camera: CameraDevice, sensor: SensorLike): boolean {
  const slot = camera.assignments[sensor.type as keyof PluginAssignments];
  return Array.isArray(slot) ? slot.some((entry) => entry.sensorId === sensor.id) : slot?.sensorId === sensor.id;
}

export function isBatteryInfo(obj: any): obj is BatteryInfoLike {
  return obj && typeof obj === 'object' && 'type' in obj && obj.type === SensorType.Battery;
}

export function isCoverControl(obj: any): obj is CoverControlLike {
  return obj && typeof obj === 'object' && 'type' in obj && obj.type === SensorType.Cover;
}

export function isDoorbellTrigger(obj: any): obj is DoorbellTriggerLike {
  return obj && typeof obj === 'object' && 'type' in obj && obj.type === SensorType.Doorbell;
}

export function isHumidifierControl(obj: any): obj is HumidifierControlLike {
  return obj && typeof obj === 'object' && 'type' in obj && obj.type === SensorType.Humidifier;
}

export function isLawnMowerControl(obj: any): obj is LawnMowerControlLike {
  return obj && typeof obj === 'object' && 'type' in obj && obj.type === SensorType.LawnMower;
}

export function isLightControl(obj: any): obj is LightControlLike {
  return obj && typeof obj === 'object' && 'type' in obj && obj.type === SensorType.Light;
}

export function isMediaPlayerControl(obj: any): obj is MediaPlayerControlLike {
  return obj && typeof obj === 'object' && 'type' in obj && obj.type === SensorType.MediaPlayer;
}

export function isMotionSensor(obj: any): obj is MotionSensorLike {
  return obj && typeof obj === 'object' && 'type' in obj && obj.type === SensorType.Motion;
}

export function isSirenControl(obj: any): obj is SirenControlLike {
  return obj && typeof obj === 'object' && 'type' in obj && obj.type === SensorType.Siren;
}

export function isThermostatControl(obj: any): obj is ThermostatControlLike {
  return obj && typeof obj === 'object' && 'type' in obj && obj.type === SensorType.Thermostat;
}

export function isVacuumControl(obj: any): obj is VacuumControlLike {
  return obj && typeof obj === 'object' && 'type' in obj && obj.type === SensorType.Vacuum;
}

export function isValveControl(obj: any): obj is ValveControlLike {
  return obj && typeof obj === 'object' && 'type' in obj && obj.type === SensorType.Valve;
}

export function isWaterHeaterControl(obj: any): obj is WaterHeaterControlLike {
  return obj && typeof obj === 'object' && 'type' in obj && obj.type === SensorType.WaterHeater;
}

export function liveViewBlocked(cameraDevice: CameraDevice): boolean {
  return cameraDevice.disabled || cameraDevice.privacy.enabled;
}

export function pausesRecording(privacy: CameraPrivacy): boolean {
  return privacy.enabled && privacy.pauseRecording;
}

export async function PromiseTimeout<T>(promise: Promise<T> | (() => Promise<T>), ms: number, cleanup?: () => void, errorMessage?: string): Promise<T> {
  let timeoutId: NodeJS.Timeout | undefined;

  const timeoutPromise = new Promise<never>((_, reject) => {
    timeoutId = setTimeout(() => {
      cleanup?.();
      reject(new Error(errorMessage ?? `Operation timed out after ${ms}ms`));
    }, ms);
  });

  try {
    const promiseFn = typeof promise === 'function' ? promise : () => promise;
    return await Promise.race([promiseFn(), timeoutPromise]);
  } finally {
    clearTimeout(timeoutId);
  }
}

export function publishedName(name: string): string {
  return trimSpecialChars(shorten(name, (text) => Buffer.byteLength(text) <= PUBLISHED_NAME_BYTES));
}

export function shownName(name: string): string {
  return shorten(name, (text) => text.length <= NAME_LENGTH);
}

export function withEntry<T>(record: Record<string, T> | undefined, id: string, value: T | undefined): Record<string, T> {
  const { [id]: _previous, ...others } = record ?? {};
  return value ? { ...others, [id]: value } : others;
}

function shorten(name: string, fits: (text: string) => boolean): string {
  let shortened = '';
  for (const char of name) {
    if (!fits(shortened + char)) break;
    shortened += char;
  }
  return shortened;
}

function trimSpecialChars(name: string): string {
  return name.replace(/^[^\p{L}\p{N}]+|[^\p{L}\p{N}]+$/gu, '');
}
