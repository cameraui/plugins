import { randomBytes } from 'crypto';
import {
  Accessory,
  AccessoryEventTypes,
  AudioBitrate,
  AudioRecordingCodecType,
  AudioRecordingSamplerate,
  AudioStreamingCodecType,
  AudioStreamingSamplerate,
  CameraController,
  CameraSensorIntent,
  CameraVideoQuality,
  Categories,
  Characteristic,
  ControllerStorage,
  H264Level,
  H264Profile,
  MediaContainerType,
  onCameraProblem,
  Service,
  SRTPCryptoSuites,
  uuid,
  VideoCodecType,
} from '../hap.js';

import { advertiserOf, baseAdvertiser } from '../constants.js';
import { onCameraDebug } from '../utils/hapDebug.js';
import * as mac from '../utils/mac.js';
import { captureSnapshot } from '../utils/placeholder.js';
import { carryOverRecordingMarks } from '../utils/recordingMarks.js';
import { ServiceNameStore } from '../utils/serviceNames.js';
import {
  filterBindAddresses,
  followInstance,
  generateValidAccessoryName,
  getHdsReason,
  liveViewBlocked,
  offersSource,
  pausesRecording,
  publishedName,
  shownName,
  showSetupCodeWhileUnpaired,
  sizeForAspectRatio,
  Subscribed,
  transcodes,
  TRANSCODING_KEYS,
  waitForPublish,
} from '../utils/utils.js';
import { bitrateAsked, lossRose, sendRates, sourceRole, viewEnded, viewLabel } from './liveLog.js';
import { RecordingDelegate } from './recordingDelegate.js';
import { CameraServices } from './services.js';
import { StreamingDelegate } from './streamingDelegate.js';
import { LOW_TIER_KBPS, TIER_AUDIO_KBPS, TierStreams } from './tierStreams.js';

import type { CameraDevice, CameraDeviceSource, DeviceStorage, JsonSchema, LoggerService, PluginAPI, SensorLike, StreamingRole, VideoCodec } from '@camera.ui/sdk';
import type { CameraControllerOptions, CameraRecordingOptions, CameraVideoTier, MacAddress, MDNSAdvertiser, PublishInfo } from '../hap.js';
import type HomeKit from '../index.js';
import type { CameraStorageValues, HomeKitPath, Transcoding } from '../types.js';
import type { TierSize, TierSource } from './tierStreams.js';

type HomeKitCodec = 'h264' | 'hevc';

const PROBE_TIMEOUT = 15_000; // only waits for a source whose codec camera.ui has not seen yet, cloud cameras start slowly
const RECOVERY_WAIT = 30_000; // HAP-NodeJS holds the running tiers this long after 'recovering'
// the highest bitrate Apple's guide allows per size, in kbps
const TIER_BITRATES: [pixels: number, kbps: number][] = [
  [3840 * 2160, 5000],
  [2560 * 1440, 3000],
  [1920 * 1080, 1800],
  [1280 * 720, 800],
  [0, 190],
];
const TIER_FRAME_RATE = 30;
const PATH_LABELS: Record<HomeKitPath, string> = { 'secure-video': 'Secure Video (HKSV3)', classic: 'Classic services' };
const PATH_HINTS: Record<HomeKitPath, string> = {
  'secure-video': 'Needs iOS 27 and takes HEVC. An H.264 main stream is transcoded, nonstop while recording is on.',
  classic: 'Also runs on older iOS and takes H.264. An HEVC main stream is transcoded, nonstop while recording is on.',
};
const TRANSCODING_LABELS: Record<Transcoding, string> = { 'when-needed': 'When needed', always: 'Always', 'as-requested': 'As HomeKit asks', never: 'Never' };
const MAIN_TRANSCODING_HINTS: Partial<Record<Transcoding, string>> = {
  'when-needed': 'Sent as the camera sends it, transcoded only when HomeKit cannot take the codec.',
  always: 'Always transcoded, in the size and frame rate of the camera. Puts extra load on the server, on Secure Video also for recordings.',
  'as-requested': 'Transcoded to the size, frame rate and bitrate HomeKit asks for. Puts extra load on the server, on Secure Video also for recordings.',
};
const SUB_TRANSCODING_HINTS: Record<Transcoding, string> = {
  'when-needed': 'Sent as the camera sends it. When HomeKit cannot take the codec, it is transcoded to the aspect ratio set under Interface.',
  always: 'Always transcoded, to the aspect ratio set under Interface. Helps when the picture looks stretched after HomeKit switches streams.',
  'as-requested': 'Transcoded to the size, frame rate and bitrate HomeKit asks for. Puts extra load on the server.',
  never: 'Never transcoded. If HomeKit cannot take the codec, it does not get this stream.',
};
const ROLE_TITLES: Record<StreamingRole, string> = { 'high-resolution': 'High Resolution', 'mid-resolution': 'Mid Resolution', 'low-resolution': 'Low Resolution' };
const STREAMING_ROLES = Object.keys(ROLE_TITLES) as StreamingRole[];

interface TierPlan extends TierSource {
  quality: CameraVideoQuality;
  fallback: TierSize;
}

interface ModernBuild {
  plans: TierPlan[];
  tiers: CameraVideoTier[];
  talkback: boolean;
  prebuffer: boolean;
  signature: string;
}

export class CameraAccessory extends Subscribed {
  public controller?: CameraController;
  public cameraStorage: DeviceStorage<CameraStorageValues>;
  public api: PluginAPI;

  private logger: LoggerService;
  private cameraLogger: LoggerService;
  private cameraDevice: CameraDevice;
  private names: ServiceNameStore;

  private accessory?: Accessory;
  private cameraServices?: CameraServices;

  private recordingDelegate?: RecordingDelegate;
  private streamingDelegate?: StreamingDelegate;
  private problems?: Disposable;
  private hapDebug?: Disposable;
  private liveViews = new Set<string>();
  private recordings = new Set<string>();
  private controllerSignature?: string;
  private pendingRebuild?: string;
  private awayTimer?: NodeJS.Timeout;

  private published = false;
  private publishing?: Promise<void>;
  private republishing?: Promise<void>;
  private cameraSeenOnline = false;
  private instanceId: Promise<string | undefined>;
  private launched: Promise<boolean>;
  private identitySettled = false;

  private path: HomeKitPath = 'secure-video';
  private fellBack = false;
  private sourceCodec: HomeKitCodec = 'hevc';
  private sourceHotMode: boolean;

  private attachedSensors = new Map<string, SensorLike>();

  private publishedExternalAccessories: Map<MacAddress, Accessory>;
  private accessoryPort: number | undefined;

  constructor(platform: HomeKit, cameraDevice: CameraDevice) {
    super();

    this.api = platform.api;
    this.logger = platform.logger;
    this.cameraLogger = cameraDevice.logger;
    this.cameraDevice = cameraDevice;
    this.publishedExternalAccessories = platform.publishedExternalAccessories;
    this.instanceId = platform.instanceId();
    this.launched = platform.launched;
    this.sourceHotMode = this.hotMode();

    this.cameraStorage = this.createCameraStorage();
    this.names = new ServiceNameStore(this.cameraStorage, this.cameraLogger);

    this.cameraDevice.onConnected.subscribe(async (connected) => {
      if (connected) {
        clearTimeout(this.awayTimer);
        this.awayTimer = undefined;
        await this.publishAccessory(this.cameraSeenOnline);
        this.cameraSeenOnline = true;
        this.controller?.updateSourceState('available');
        this.recordingDelegate?.resumePrebuffer();
      } else {
        await this.sourceLost();
      }
    });

    this.cameraDevice.onPropertyChange('disabled').subscribe(() => {
      this.stopLiveView();
      this.showCameraOff();
      this.recordingDelegate?.refreshPrebuffer();
    });

    this.cameraDevice.onPropertyChange('privacy').subscribe(({ oldData, newData }) => {
      if (oldData.enabled !== newData.enabled) {
        this.stopLiveView();
      }
      if (pausesRecording(oldData) !== pausesRecording(newData)) {
        this.showCameraOff();
        this.recordingDelegate?.refreshPrebuffer();
      }
    });

    this.cameraDevice.onPropertyChange('sources').subscribe(async () => {
      this.followSourceHotMode();
      this.updateTranscodingSchemas();
      if (!(await this.followSourceCodec())) {
        this.followControllerOptions('The sources changed');
      }
    });

    this.publishAccessory();
  }

  public get eventActive(): boolean {
    return this.cameraServices?.eventActive ?? false;
  }

  public attachSensor(sensor: SensorLike): void {
    this.attachedSensors.set(sensor.id, sensor);
    this.cameraServices?.addSensor(sensor);
  }

  public learnTierSize(source: CameraDeviceSource, size: TierSize): void {
    const known = this.cameraStorage.values.tierSizes?.[source._id];
    if (known?.width === size.width && known.height === size.height) {
      return;
    }

    this.cameraStorage
      .setInternalValue('tierSizes', { ...this.cameraStorage.values.tierSizes, [source._id]: size })
      .then(() => this.followControllerOptions(`${sourceRole(source)} streams ${size.width}x${size.height}`))
      .catch((error) => {
        this.cameraLogger.debug('Could not save the stream size', error);
      });
  }

  public detachSensor(sensorId: string): void {
    if (this.attachedSensors.delete(sensorId)) {
      this.cameraServices?.removeSensor(sensorId);
    }
  }

  public async teardown(destroy?: boolean): Promise<void> {
    // a publish still running would leave its accessory on the network
    await this.publishing;
    await this.stopAccessory(destroy);
  }

  private get advertiser(): MDNSAdvertiser {
    return advertiserOf(this.cameraStorage.values.advertiser);
  }

  private get cameraOff(): boolean {
    return this.cameraDevice.disabled || pausesRecording(this.cameraDevice.privacy);
  }

  private async stopAccessory(destroy?: boolean): Promise<void> {
    const wasPublished = this.published;
    this.published = false;

    if (this.accessory) {
      const accessory = this.accessory;
      try {
        if (destroy) {
          this.cameraLogger.log('Removing...');
          await this.accessory.destroy();
        } else if (wasPublished) {
          this.cameraLogger.log('Stopping...');
          await this.accessory.unpublish();
        }
      } finally {
        await this.resetAccessory(destroy);
        const advertiseAddress = await this.cameraStorage.getValue<string>('advertiseAddress');
        if (this.publishedExternalAccessories.get(advertiseAddress!) === accessory) {
          this.publishedExternalAccessories.delete(advertiseAddress!);
        }
      }
    }
  }

  private publishAccessory(republish?: boolean): Promise<void> {
    this.publishing ??= this.runPublishAccessory(republish).finally(() => {
      this.publishing = undefined;
    });
    return this.publishing;
  }

  private async runPublishAccessory(republish?: boolean): Promise<void> {
    if (!this.published) {
      if (!(await this.launched)) return;

      try {
        await this.settleIdentity();

        const accessoryPin = await this.cameraStorage.getValue<string>('accessoryPin');
        const advertiseAddress = await this.cameraStorage.getValue<string>('advertiseAddress');
        const accessoryPortOverride = this.cameraStorage.values.accessoryPortOverride;

        if (this.publishedExternalAccessories.has(advertiseAddress!)) {
          throw new Error(`Accessory ${this.cameraDevice.name} experienced an address collision.`);
        }

        if (!republish) {
          this.cameraLogger.log(`Publishing camera (${this.advertiser})`);
        } else {
          this.cameraLogger.log(`Republishing camera (${this.advertiser})`);
        }

        const codec = await this.detectSourceCodec();
        this.sourceCodec = homeKitCodecOf(codec);
        this.path = await this.settlePath(codec);
        this.fellBack = false;
        await this.carryOverTranscoding();
        this.setupAccessory();

        this.accessory!.on(AccessoryEventTypes.LISTENING, (port: number) => {
          this.accessoryPort = port;
          this.cameraLogger.debug(`is running on port ${port}`);
        });
        showSetupCodeWhileUnpaired(this.accessory!, this.cameraLogger, 'the camera', accessoryPin!);

        const addresses = filterBindAddresses(await this.api.coreManager.getServerAddresses(), this.cameraLogger);
        let bind = addresses.length ? addresses : undefined;

        if (!bind) {
          this.cameraLogger.debug('No usable server address, binding to: 0.0.0.0');
          bind = ['0.0.0.0'];
        }

        const port = accessoryPortOverride === 0 && this.accessoryPort === undefined ? undefined : accessoryPortOverride || this.accessoryPort;

        const publishInfo: PublishInfo = {
          username: advertiseAddress!,
          pincode: accessoryPin!,
          category: this.accessory!.category,
          port,
          bind,
          addIdentifyingMaterial: true,
          advertiser: this.advertiser,
        };

        if (this.path === 'secure-video') {
          await carryOverRecordingMarks(advertiseAddress!, this.accessory!.UUID);
        }
        await this.accessory!.publish(publishInfo);

        this.publishedExternalAccessories.set(advertiseAddress!, this.accessory!);

        this.published = true;
      } catch (error) {
        this.cameraLogger.error('Error publishing camera', error);
        // keep the pairing, destroying the accessory here would delete it
        await this.accessory?.unpublish();
        await this.unpublishAccessory();
      }
    }
  }

  private async settleIdentity(): Promise<void> {
    if (this.identitySettled) {
      return;
    }

    await followInstance(this.cameraStorage, await this.instanceId, async () => {
      Accessory.cleanupAccessoryData((await this.cameraStorage.getValue<string>('advertiseAddress'))!);
      await this.cameraStorage.setValue('republishId', randomBytes(8).toString('hex'));
      await this.cameraStorage.setValue('accessoryPin', mac.randomPinCode());
      this.cameraLogger.attention('camera.ui runs on a copy of another server, so this camera has a new identity. Pair it again in the Home app.');
    });

    // the schema only reads the pin, one made there changes on every read
    if (!this.cameraStorage.values.accessoryPin) {
      await this.cameraStorage.setValue('accessoryPin', mac.randomPinCode());
    }
    this.identitySettled = true;
  }

  private async unpublishAccessory(reset?: boolean): Promise<void> {
    if (this.accessory) {
      if (!reset) {
        this.accessory.controllerStorage = new ControllerStorage(this.accessory);
      }

      await this.stopAccessory(reset);
    }
  }

  private republishAccessory(reset?: boolean): Promise<void> {
    const run = this.runRepublishAccessory(reset);
    this.republishing = run.catch(() => {});
    return run;
  }

  private async runRepublishAccessory(reset?: boolean): Promise<void> {
    if (reset) {
      await this.cameraStorage.setValue('republishId', randomBytes(8).toString('hex'));
      await this.cameraStorage.setValue('accessoryPin', mac.randomPinCode());
    }
    await this.publishing;
    await this.unpublishAccessory(reset);
    await this.publishAccessory(!reset);
  }

  private async resetAccessory(destroy?: boolean): Promise<void> {
    if (destroy) {
      this.accessoryPort = undefined;
    }

    await this.recordingDelegate?.stop();
    this.recordingDelegate = undefined;
    await this.streamingDelegate?.cleanup();
    this.streamingDelegate = undefined;
    this.cameraServices?.cleanup();
    this.cameraServices = undefined;
    this.problems?.[Symbol.dispose]();
    this.problems = undefined;
    this.hapDebug?.[Symbol.dispose]();
    this.hapDebug = undefined;
    this.controller?.removeAllListeners();
    this.controller = undefined;
    this.liveViews.clear();
    this.recordings.clear();
    this.pendingRebuild = undefined;
    this.controllerSignature = undefined;
    clearTimeout(this.awayTimer);
    this.awayTimer = undefined;
    this.accessory?.removeAllListeners();
    this.accessory = undefined;
    this.unsubscribe();
  }

  private setupAccessory(): void {
    this.cameraLogger.log('Configuring camera...');

    const republishId = this.cameraStorage.values.republishId;
    const accessoryUUID = uuid.generate(republishId + '-' + this.cameraDevice.id);

    this.accessory = new Accessory(publishedName(generateValidAccessoryName(this.cameraDevice.name)), accessoryUUID);
    this.accessory.category = this.cameraDevice.type === 'doorbell' ? Categories.VIDEO_DOORBELL : Categories.IP_CAMERA;

    const accessoryInformation = this.accessory.getService(Service.AccessoryInformation);

    accessoryInformation?.setCharacteristic(Characteristic.Name, shownName(this.cameraDevice.name));
    if (accessoryInformation) this.names.keep(accessoryInformation, shownName(this.cameraDevice.name));
    accessoryInformation?.setCharacteristic(Characteristic.Manufacturer, 'camera.ui');
    accessoryInformation?.setCharacteristic(Characteristic.Identify, true);

    if (this.cameraDevice.info.manufacturer) accessoryInformation?.setCharacteristic(Characteristic.Manufacturer, this.cameraDevice.info.manufacturer);
    if (this.cameraDevice.info.model) accessoryInformation?.setCharacteristic(Characteristic.Model, this.cameraDevice.info.model);
    if (this.cameraDevice.info.serialNumber) accessoryInformation?.setCharacteristic(Characteristic.SerialNumber, this.cameraDevice.info.serialNumber);
    if (this.cameraDevice.info.firmwareVersion) accessoryInformation?.setCharacteristic(Characteristic.FirmwareRevision, this.cameraDevice.info.firmwareVersion);

    this.accessory.on(AccessoryEventTypes.IDENTIFY, () => this.cameraLogger.debug('identified!'));

    this.addSubscriptions(
      this.cameraDevice.onPropertyChange('type').subscribe(({ newData }) => {
        this.cameraLogger.debug('Changing accessory category to', newData);

        if (this.accessory) {
          this.accessory.category = newData === 'doorbell' ? Categories.VIDEO_DOORBELL : Categories.IP_CAMERA;
        }
      }),

      this.cameraDevice.onPropertyChange('name').subscribe(({ newData }) => {
        this.cameraLogger.debug('Changing accessory name', newData);
        accessoryInformation?.setCharacteristic(Characteristic.Name, shownName(this.cameraDevice.name));
        if (accessoryInformation) this.names.keep(accessoryInformation, shownName(this.cameraDevice.name));
      }),

      this.cameraDevice.onPropertyChange('info').subscribe(({ newData }) => {
        this.cameraLogger.debug('Changing accessory information', newData);
        if (newData.manufacturer) accessoryInformation?.setCharacteristic(Characteristic.Manufacturer, newData.manufacturer);
        if (newData.model) accessoryInformation?.setCharacteristic(Characteristic.Model, newData.model);
        if (newData.serialNumber) accessoryInformation?.setCharacteristic(Characteristic.SerialNumber, newData.serialNumber);
        if (newData.firmwareVersion) accessoryInformation?.setCharacteristic(Characteristic.FirmwareRevision, newData.firmwareVersion);
      }),
    );

    this.cameraServices = new CameraServices(this.accessory, this.cameraDevice, this.attachedSensors.values(), this.names, (detected) =>
      this.controller?.updateMotionDetected(detected),
    );

    if (this.path === 'secure-video') {
      this.problems = onCameraProblem(this.accessory.UUID, (problem) => {
        if (problem.level === 'error') {
          this.cameraLogger.error(problem.sentence);
        } else {
          this.cameraLogger.warn(problem.sentence);
        }
      });
      this.followDebug(this.cameraStorage.values.hapDebug);
      this.controller = this.tryModernController(this.cameraServices.motionService);
    }
    if (this.controller) {
      this.cameraLogger.log(this.sourceCodec === 'h264' ? 'Using Secure Video (HKSV3), the H.264 main stream is transcoded to HEVC' : 'Using Secure Video (HKSV3)');
    } else {
      this.cameraLogger.log(this.sourceCodec === 'hevc' ? 'Using the classic services, the HEVC main stream is transcoded to H.264' : 'Using the classic services');
      this.recordingDelegate = new RecordingDelegate(this, this.accessory, this.cameraDevice);
      this.controller = new CameraController(this.createControllerOptions());
    }
    this.accessory.configureController(this.controller);
    if (!this.cameraDevice.connected) {
      this.controller.updateSourceState('away');
    }
    this.showCameraOff();
  }

  private followDebug(enabled: boolean): void {
    this.hapDebug?.[Symbol.dispose]();
    this.hapDebug =
      enabled && this.accessory && this.path === 'secure-video'
        ? onCameraDebug(this.accessory.UUID, (sentence) => this.cameraLogger.debug(`[HAP] ${sentence}`))
        : undefined;
  }

  private tryModernController(motionService: Service): CameraController | undefined {
    try {
      const build = this.modernBuild();
      const controller = this.createModernController(motionService, build);
      this.controllerSignature = build.signature;
      return controller;
    } catch (error) {
      this.cameraLogger.error('Secure Video could not be set up, the camera runs on the classic services until the next start', error);
      this.problems?.[Symbol.dispose]();
      this.problems = undefined;
      this.path = 'classic';
      this.fellBack = true;
      this.followDebug(false);
      return undefined;
    }
  }

  private async sourceLost(): Promise<void> {
    if (this.path === 'classic') {
      await this.streamingDelegate?.stopAllSessions();
      return;
    }

    this.controller?.updateSourceState('recovering');
    clearTimeout(this.awayTimer);
    this.awayTimer = setTimeout(() => {
      this.awayTimer = undefined;
      this.controller?.updateSourceState('away');
    }, RECOVERY_WAIT);
  }

  private showCameraOff(): void {
    const value = this.cameraOff ? Characteristic.ManuallyDisabled.DISABLED : Characteristic.ManuallyDisabled.ENABLED;
    for (const service of [Service.CameraOperatingMode, Service.CameraGlobalOperatingMode]) {
      this.accessory?.getService(service)?.updateCharacteristic(Characteristic.ManuallyDisabled, value);
    }
  }

  private stopLiveView(): void {
    this.streamingDelegate?.stopAllSessions();
    for (const sessionIdentifier of this.liveViews) {
      this.controller?.forceStopStreamingSession(sessionIdentifier);
    }
  }

  private createCameraStorage(): DeviceStorage<CameraStorageValues> {
    return this.cameraDevice.createStorage<CameraStorageValues>([
      {
        type: 'string',
        key: 'qrCode',
        title: 'QR Code',
        description: 'Scan in the Home app to pair the camera.',
        format: 'qrCode',
        group: 'Pairing',
        readonly: true,
        onGet: async () => {
          // the code exists only once the accessory is published: at the start, after a reset or a changed option
          await waitForPublish(this.republishing, this.publishing);
          return this.published ? (this.accessory?.setupURI() ?? '') : '';
        },
      },
      {
        type: 'string',
        key: 'accessoryPin',
        title: 'PIN',
        description: 'Manual pairing code for the Home app.',
        group: 'Pairing',
        store: true,
        readonly: true,
        onGet: async () => {
          return this.cameraStorage.values.accessoryPin ?? '';
        },
      },
      {
        type: 'button',
        title: 'Reset Pairing',
        key: 'reset',
        group: 'Pairing',
        description: 'Unpair and generate a new pairing code.',
        color: 'danger',
        onSet: async () => {
          this.cameraLogger.log('Reset pairing...');
          await this.republishAccessory(true);
        },
      },
      {
        type: 'string',
        key: 'path',
        title: 'HomeKit path',
        description: 'The HomeKit services the camera uses, the pairing stays when you change them.',
        group: 'Video',
        enum: ['secure-video', 'classic'],
        enumLabels: PATH_LABELS,
        enumDescriptions: PATH_HINTS,
        store: true,
        onSet: async (path: HomeKitPath, previous?: HomeKitPath) => {
          if (!previous || path === previous) {
            return;
          }
          this.cameraLogger.log(
            `HomeKit path changed to ${PATH_LABELS[path]}, republishing. Home can take up to a minute to catch up, reopen the Home app if live view doesn't start`,
          );
          await this.republishAccessory();
        },
      },
      ...STREAMING_ROLES.map((role) => this.transcodingSchema(role)),
      {
        type: 'boolean',
        key: 'allowHighRemoteBitrate',
        title: 'Allow high bitrate for remote view',
        description:
          'Away from home the main stream is stated at 1.8 Mbit/s at most, so the iPhone takes it also when it sends more. On a weak connection the picture can stall.',
        group: 'Video',
        condition: { key: 'path', value: 'secure-video' },
        defaultValue: true,
        store: true,
        onSet: async (state: boolean) => {
          this.cameraLogger.log('Allow high bitrate for remote view:', state);
        },
      },
      {
        type: 'boolean',
        key: 'alwaysTranscodeForRecording',
        title: 'Always transcode recordings',
        description:
          'Transcode recordings to H.264 in the size, frame rate and bitrate HomeKit asks for, even when it could take the stream as is. Puts extra load on the server.',
        group: 'Video',
        condition: { key: 'path', value: 'classic' },
        defaultValue: false,
        store: true,
        onSet: async (state: boolean) => {
          this.cameraLogger.log('Always transcode recordings:', state);
          this.recordingDelegate?.refreshPrebuffer();
        },
      },
      {
        type: 'boolean',
        key: 'useHardwareAcceleration',
        title: 'Use Hardware Acceleration',
        description: 'Use the GPU for transcoding if one is available. On the classic services this covers the live view, recordings have their own setting.',
        group: 'Video',
        defaultValue: true,
        store: true,
        onSet: async (state: boolean) => {
          this.cameraLogger.log('Use hardware acceleration:', state);
          this.applyToController();
        },
      },
      {
        type: 'boolean',
        key: 'useHardwareAccelerationForRecording',
        title: 'Use Hardware Acceleration for recordings',
        description: 'Use the GPU when a recording has to be transcoded, if one is available. Turn it off for a camera whose recordings break up.',
        group: 'Video',
        condition: { key: 'path', value: 'classic' },
        defaultValue: true,
        store: true,
        onSet: async (state: boolean) => {
          this.cameraLogger.log('Use hardware acceleration for recordings:', state);
          this.recordingDelegate?.refreshPrebuffer();
        },
      },
      {
        type: 'boolean',
        key: 'hapDebug',
        title: 'HAP-NodeJS Debug',
        description: 'Write what HAP-NodeJS does for this camera to its log, as debug entries.',
        group: 'Video',
        condition: { key: 'path', value: 'secure-video' },
        defaultValue: false,
        store: true,
        onSet: async (state: boolean) => {
          this.cameraLogger.log('HAP-NodeJS debug:', state);
          this.followDebug(state);
        },
      },
      {
        type: 'number',
        key: 'accessoryPort',
        title: 'Port',
        description: 'Network port the accessory currently uses.',
        group: 'Connection',
        readonly: true,
        onGet: async () => {
          return this.accessoryPort;
        },
      },
      {
        type: 'number',
        key: 'accessoryPortOverride',
        title: 'Override Port',
        description: 'Force a fixed port (0 = automatic).',
        group: 'Connection',
        store: true,
        required: false,
        defaultValue: 0,
        minimum: 0,
        maximum: 65535,
        onSet: async () => {
          await this.republishAccessory();
        },
      },
      {
        type: 'string',
        key: 'advertiser',
        title: 'mDNS advertiser',
        description: 'Backend used to announce the accessory on the network.',
        group: 'Connection',
        store: true,
        defaultValue: baseAdvertiser[0],
        enum: baseAdvertiser,
        onSet: async (newAdvertiser: any) => {
          const advertiser = advertiserOf(newAdvertiser);
          this.cameraLogger.log('Changing mDNS advertiser to:', advertiser);
          await this.republishAccessory();
        },
      },
      {
        type: 'string',
        key: 'advertiseAddress',
        title: 'Username',
        description: 'Generated accessory MAC address.',
        readonly: true,
        hidden: true,
        onGet: async () => {
          const republishId = this.cameraStorage.values.republishId;
          return mac.generate(`${republishId}-${this.cameraDevice.id}`);
        },
      },
      {
        type: 'string',
        key: 'republishId',
        title: 'Republish ID',
        description: 'Internal ID used when republishing the accessory.',
        store: true,
        hidden: true,
        defaultValue: '',
      },
    ]);
  }

  private transcodingSchema(role: StreamingRole): JsonSchema {
    const source = this.cameraDevice.sources.find((candidate) => candidate.role === role);
    const main = source?._id === this.cameraDevice.streamSource._id;
    const title = `Transcoding (${ROLE_TITLES[role]})`;
    return {
      type: 'string',
      key: TRANSCODING_KEYS[role],
      title,
      description: 'How this stream reaches HomeKit.',
      group: 'Video',
      enum: main ? ['when-needed', 'always', 'as-requested'] : ['when-needed', 'always', 'as-requested', 'never'],
      enumLabels: TRANSCODING_LABELS,
      enumDescriptions: main ? MAIN_TRANSCODING_HINTS : SUB_TRANSCODING_HINTS,
      hidden: !source,
      defaultValue: 'when-needed',
      store: true,
      onSet: async (transcoding: Transcoding) => {
        this.cameraLogger.log(`${title}:`, TRANSCODING_LABELS[transcoding]);
        this.applyToController();
      },
    };
  }

  private async updateTranscodingSchemas(): Promise<void> {
    for (const role of STREAMING_ROLES) {
      await this.cameraStorage.changeSchema(TRANSCODING_KEYS[role], this.transcodingSchema(role));
    }
  }

  private followSourceHotMode(): void {
    const hotMode = this.hotMode();
    if (hotMode === this.sourceHotMode) {
      return;
    }

    this.sourceHotMode = hotMode;
    this.cameraLogger.debug(`Hot mode of the main stream turned ${hotMode ? 'on' : 'off'}`);
    this.recordingDelegate?.refreshPrebuffer();
  }

  private applyToController(): void {
    if (this.path === 'secure-video') {
      this.scheduleRebuild('Updating the camera in HomeKit', true);
    }
  }

  private followControllerOptions(reason: string): void {
    if (!this.published || this.path !== 'secure-video' || this.modernBuild().signature === this.controllerSignature) {
      return;
    }

    // replacing the controller ends every view and recording
    if (this.liveViews.size || this.recordings.size) {
      if (!this.pendingRebuild) this.cameraLogger.debug(`${reason}, HomeKit is told once no view or recording is open`);
      this.pendingRebuild = reason;
      return;
    }
    this.scheduleRebuild(`${reason}, updating the camera in HomeKit`, false);
  }

  private rebuildWhenIdle(): void {
    if (this.pendingRebuild && !this.liveViews.size && !this.recordings.size) {
      this.scheduleRebuild(`${this.pendingRebuild}, updating the camera in HomeKit`, false);
    }
  }

  private scheduleRebuild(message: string, force: boolean): void {
    // HAP-NodeJS refuses a replacement from inside one of its own calls
    setImmediate(() => {
      this.rebuildController(message, force).catch((error) => this.cameraLogger.error('Could not update the camera in HomeKit', error));
    });
  }

  private async rebuildController(message: string, force: boolean): Promise<void> {
    await this.republishing;
    await this.publishing;
    const { accessory, controller, cameraServices } = this;
    if (!this.published || this.path !== 'secure-video' || !accessory || !controller || !cameraServices) {
      return;
    }

    const build = this.modernBuild();
    if (!force && build.signature === this.controllerSignature) {
      return;
    }

    this.pendingRebuild = undefined;
    const replacement = this.createModernController(cameraServices.motionService, build);
    if (!this.cameraDevice.connected) {
      replacement.updateSourceState('away');
    }
    this.cameraLogger.log(message);
    accessory.replaceController(controller, replacement);
    controller.removeAllListeners();
    this.controller = replacement;
    this.controllerSignature = build.signature;
    this.liveViews.clear();
    this.recordings.clear();
    this.showCameraOff();
  }

  private hotMode(): boolean {
    return this.cameraDevice.streamSource.hotMode !== false;
  }

  private async followSourceCodec(): Promise<boolean> {
    const codec = this.cameraDevice.streamSource.videoCodec;
    if (!this.published || this.publishing || !codec) {
      return false;
    }

    // a camera whose path is pinned only now can land on the other path, HomeKit takes that at a start
    const path = await this.settlePath(codec);
    if (path !== this.path && !this.fellBack) {
      this.cameraLogger.log(`Main stream codec is ${codec}, republishing on the ${PATH_LABELS[path]}`);
      await this.republishAccessory();
      return true;
    }
    if (homeKitCodecOf(codec) === this.sourceCodec) {
      return false;
    }

    this.sourceCodec = homeKitCodecOf(codec);
    if (this.path === 'classic') {
      this.cameraLogger.log(`Main stream codec changed to ${codec}${this.sourceCodec === 'hevc' ? ', HomeKit gets it transcoded to H.264' : ''}`);
      this.recordingDelegate?.refreshPrebuffer();
    } else {
      this.scheduleRebuild(`Main stream codec changed to ${codec}${this.sourceCodec === 'h264' ? ', HomeKit gets it transcoded to HEVC' : ''}`, true);
    }
    return true;
  }

  private async settlePath(codec?: VideoCodec): Promise<HomeKitPath> {
    const { path, forceLegacyPath } = this.cameraStorage.values;
    if (path) {
      return path;
    }

    // a camera stays on the path it ran on before, also when its main stream changes codec
    const settled = forceLegacyPath || homeKitCodecOf(codec) === 'h264' ? 'classic' : 'secure-video';
    if (forceLegacyPath || codec) {
      await this.cameraStorage.setValue('path', settled);
      await this.cameraStorage.setInternalValue('forceLegacyPath', undefined);
      this.cameraLogger.debug(`HomeKit path set to ${PATH_LABELS[settled]}`);
    }
    return settled;
  }

  private async carryOverTranscoding(): Promise<void> {
    const { path, alwaysTranscode, streamAsRequested, allowTranscodingForMobileData } = this.cameraStorage.values;
    if (!path || (alwaysTranscode === undefined && streamAsRequested === undefined && allowTranscodingForMobileData === undefined)) {
      return;
    }

    if (path === 'classic' && (alwaysTranscode || streamAsRequested)) {
      for (const key of Object.values(TRANSCODING_KEYS)) {
        await this.cameraStorage.setInternalValue(key, streamAsRequested ? 'as-requested' : 'always');
      }
    }
    if (path === 'secure-video' && allowTranscodingForMobileData === false) {
      await this.cameraStorage.setInternalValue(TRANSCODING_KEYS['mid-resolution'], 'never');
      await this.cameraStorage.setInternalValue(TRANSCODING_KEYS['low-resolution'], 'never');
    }
    for (const key of ['alwaysTranscode', 'streamAsRequested', 'allowTranscodingForMobileData']) {
      await this.cameraStorage.setInternalValue(key, undefined);
    }
  }

  private async detectSourceCodec(): Promise<VideoCodec | undefined> {
    const source = this.cameraDevice.streamSource;
    let codec = source.videoCodec;
    if (!codec) {
      try {
        const timeout = new Promise<undefined>((resolve) => setTimeout(() => resolve(undefined), PROBE_TIMEOUT));
        const probe = await Promise.race([source.probeStream({ video: true, audio: false }), timeout]);
        codec = probe?.video[0]?.codec;
      } catch (error) {
        this.cameraLogger.warn('Main stream probe failed', error);
      }
    }
    if (codec) {
      this.cameraLogger.debug(`Main stream codec ${codec}`);
    } else {
      this.cameraLogger.log('Main stream codec unknown, assuming HEVC');
    }
    if (codec && codec !== 'H264' && codec !== 'H265') {
      this.cameraLogger.log(`${codec} is neither H.264 nor H.265, HomeKit gets the stream transcoded to H.264`);
    }
    return codec;
  }

  private modernBuild(): ModernBuild {
    const plans = this.tierPlans();
    const tiers: CameraVideoTier[] = plans.map((plan, index) => {
      const size = this.tierSize(plan);
      const bitrate = plan.quality === CameraVideoQuality.LOW ? LOW_TIER_KBPS : TIER_BITRATES.find(([pixels]) => size.width * size.height >= pixels)![1];
      return { id: plan.tierId, width: size.width, height: size.height, frameRate: TIER_FRAME_RATE, bitrate, quality: plan.quality, use: index === 0 ? 'both' : 'view' };
    });
    const streamSource = this.cameraDevice.streamSource;
    const talkback = !streamSource.backchannelDisabled && (!streamSource.videoCodec || !!streamSource.backchannelAudioCodec);
    const prebuffer = this.hotMode();
    const signature = JSON.stringify({ sources: plans.map((plan) => plan.source._id), tiers, talkback, prebuffer });
    return { plans, tiers, talkback, prebuffer, signature };
  }

  private createModernController(motionService: Service, { plans, tiers, talkback, prebuffer }: ModernBuild): CameraController {
    const controller = new CameraController({
      cameraCapabilities: {
        videoSensors: [
          {
            uuid: uuid.generate(`${this.cameraDevice.id}-sensor`),
            dimensions: { width: tiers[0].width, height: tiers[0].height },
            intent: CameraSensorIntent.MAIN,
            tiers,
            audio: { bitrate: TIER_AUDIO_KBPS },
          },
        ],
        streaming: { delegate: new TierStreams(this, this.cameraDevice, plans, tiers, talkback) },
        snapshot: () => captureSnapshot(this.cameraDevice, this.eventActive),
        // a hub can turn Manually Disabled off in Home, camera.ui still decides
        recording: { prebuffer, shouldRecord: () => !this.cameraOff },
      },
      sensors: { motion: motionService },
    });

    controller.on('live-view-started', ({ sessionIdentifier }) => {
      this.liveViews.add(sessionIdentifier);
      if (liveViewBlocked(this.cameraDevice)) {
        controller.forceStopStreamingSession(sessionIdentifier);
      }
    });
    controller.on('live-view-ended', ({ sessionIdentifier }) => {
      this.liveViews.delete(sessionIdentifier);
      this.rebuildWhenIdle();
    });
    controller.on('recording-started', ({ sensorUUID, streamId }) => this.recordings.add(`${sensorUUID}/${streamId}`));
    controller.on('recording-ended', ({ sensorUUID, streamId }) => {
      this.recordings.delete(`${sensorUUID}/${streamId}`);
      this.rebuildWhenIdle();
    });
    controller.on('operating-mode-change', ({ field, value, reason }) => this.cameraLogger.debug(`[HKSV] ${field} ${value} (${reason})`));
    this.logModernViews(controller, plans, tiers);

    return controller;
  }

  private logModernViews(controller: CameraController, plans: TierPlan[], tiers: CameraVideoTier[]): void {
    const tierName = (tierId: number) => {
      const plan = plans.find((candidate) => candidate.tierId === tierId);
      return plan ? `tier ${tierId} ${sourceRole(plan.source)}` : `tier ${tierId}`;
    };

    controller.on('live-view-started', (view) => {
      const label = viewLabel(view.sessionIdentifier);
      if (view.where === 'away') {
        this.cameraLogger.log(`[Live] View ${label} from away: WebRTC, ${tiers.length} ${tiers.length === 1 ? 'tier' : 'tiers'}`);
        return;
      }
      const tier = tiers.find(({ id }) => id === view.tierId);
      this.cameraLogger.log(`[Live] View ${label} at home: ${tierName(view.tierId)}, ${tier?.width}x${tier?.height}, ${tier?.bitrate} kbit/s`);
    });

    controller.on('live-view-tier-change', ({ sessionIdentifier, tierId, previousTierId }) => {
      this.cameraLogger.log(`[Live] ${viewLabel(sessionIdentifier)} ${previousTierId === undefined ? 'on' : 'switched to'} ${tierName(tierId)}`);
    });

    controller.on('live-view-bitrate-request', ({ sessionIdentifier, bitrate, sentBitrate }) => {
      this.cameraLogger.debug(`[Live] ${viewLabel(sessionIdentifier)} ${bitrateAsked(bitrate, sentBitrate)}`);
    });

    controller.on('live-view-loss', ({ sessionIdentifier, lost, packetsLost }) => {
      this.cameraLogger.debug(`[Live] ${viewLabel(sessionIdentifier)} ${lossRose(lost, packetsLost)}`);
    });

    controller.on('live-view-ended', ({ sessionIdentifier, statistics }) => {
      if (!statistics) return;
      const label = viewLabel(sessionIdentifier);
      const sending = statistics.seconds - (statistics.firstPicture ?? 0) / 1000;
      const rates = sendRates(statistics.framesSent, statistics.octetsSent, sending);
      const viewed = statistics.tierIds?.length ? statistics.tierIds.map(tierName).join(', then ') : tiers.length === 1 ? tierName(tiers[0].id) : 'tier unknown';
      const sent = statistics.tiers?.flatMap(({ tierId, framesSent, octetsSent }) => {
        const tierRates = framesSent > 0 && sendRates(framesSent, octetsSent, sending);
        return tierRates ? [{ name: tierName(tierId), ...tierRates }] : [];
      });
      const away = statistics.tierIds && { viewed, sent };
      this.cameraLogger.log(`[Live] ${label} ${viewEnded({ ...statistics, ...rates, ...away })}`);
    });

    controller.on('recording-started', ({ streamId, tierIds }) => this.cameraLogger.log(`[HKSV] Recording ${streamId} started on ${tierName(tierIds[0])}`));

    controller.on('recording-ended', ({ streamId, outcome, reason, segments }) => {
      const closed = reason === undefined ? '' : ` (${getHdsReason(reason)})`;
      const line = `[HKSV] Recording ${streamId} ended: ${segments} ${segments === 1 ? 'segment' : 'segments'}${outcome === 'ended' ? '' : `, ${outcome}${closed}`}`;
      if (outcome === 'failed' || outcome === 'gap') {
        this.cameraLogger.warn(line);
      } else {
        this.cameraLogger.log(line);
      }
    });
  }

  private tierPlans(): TierPlan[] {
    const { streamSource, midResolutionSource, lowResolutionSource } = this.cameraDevice;
    const storage = this.cameraStorage.values;
    const plans: TierPlan[] = [{ tierId: 1, source: streamSource, quality: CameraVideoQuality.HIGH, fallback: { width: 1920, height: 1080 } }];
    const candidates = [
      { source: midResolutionSource, quality: CameraVideoQuality.MEDIUM, fallback: { width: 1280, height: 720 } },
      { source: lowResolutionSource, quality: CameraVideoQuality.LOW, fallback: { width: 640, height: 360 } },
    ];
    for (const { source, quality, fallback } of candidates) {
      if (source && offersSource(this.cameraDevice, storage, source, 'H265') && !plans.some((plan) => plan.source._id === source._id)) {
        plans.push({ tierId: plans.length + 1, source, quality, fallback });
      }
    }
    return plans;
  }

  private tierSize(plan: TierPlan): TierSize {
    const learned = this.cameraStorage.values.tierSizes?.[plan.source._id];
    const size = learned ? { width: learned.width, height: learned.height } : plan.fallback;
    if (plan.tierId === 1 || !transcodes(this.cameraDevice, this.cameraStorage.values, plan.source, 'H265')) {
      return size;
    }
    // HomeKit keeps the frame of the first tier it shows, a sub stream in another aspect ratio looks stretched after a switch
    return sizeForAspectRatio(size, this.cameraDevice.interfaceSettings.aspectRatio);
  }

  private createControllerOptions(): CameraControllerOptions {
    this.streamingDelegate = new StreamingDelegate(this, this.cameraDevice);

    return {
      cameraStreamCount: 10,
      delegate: this.streamingDelegate,
      streamingOptions: {
        supportedCryptoSuites: [SRTPCryptoSuites.AES_CM_128_HMAC_SHA1_80],
        video: {
          resolutions: [
            [320, 180, 30],
            [320, 240, 15], // required by Apple Watch
            [320, 240, 30],
            [480, 270, 30],
            [480, 360, 30],
            [640, 360, 30],
            [640, 480, 30],
            [1280, 720, 30],
            [1280, 960, 30],
            [1920, 1080, 30],
          ],
          codec: {
            profiles: [H264Profile.BASELINE],
            levels: [H264Level.LEVEL3_1, H264Level.LEVEL3_2, H264Level.LEVEL4_0],
          },
        },
        audio: {
          codecs: [
            {
              type: AudioStreamingCodecType.OPUS,
              // required by Apple Watch
              samplerate: AudioStreamingSamplerate.KHZ_8,
            },
            {
              type: AudioStreamingCodecType.OPUS,
              samplerate: AudioStreamingSamplerate.KHZ_16,
            },
            {
              type: AudioStreamingCodecType.OPUS,
              samplerate: AudioStreamingSamplerate.KHZ_24,
            },
          ],
          twoWayAudio: true,
        },
      },
      recording: {
        options: this.createRecordingOptions(),
        delegate: this.recordingDelegate!,
      },
      sensors: {
        motion: this.cameraServices!.motionService,
      },
    };
  }

  private createRecordingOptions(): CameraRecordingOptions {
    return {
      prebufferLength: 8000,
      mediaContainerConfiguration: [
        {
          type: MediaContainerType.FRAGMENTED_MP4,
          fragmentLength: 4000,
        },
      ],
      video: {
        type: VideoCodecType.H264,
        parameters: {
          levels: [H264Level.LEVEL3_1, H264Level.LEVEL3_2, H264Level.LEVEL4_0],
          profiles: [H264Profile.MAIN],
        },
        resolutions: [
          [1280, 720, 30],
          [1920, 1080, 30],
        ],
      },
      audio: {
        codecs: [
          {
            type: AudioRecordingCodecType.AAC_LC,
            bitrateMode: AudioBitrate.VARIABLE,
            samplerate: AudioRecordingSamplerate.KHZ_32,
            audioChannels: 1,
          },
        ],
      },
    };
  }
}

function homeKitCodecOf(codec?: VideoCodec): HomeKitCodec {
  return !codec || codec === 'H265' ? 'hevc' : 'h264';
}
