import { hardwareFields } from './s4-hardware.js';
import { Focus } from './s4-focus.js';
import { s4Quality, type S4Frame } from './s4-quality.js';
import { DoorbellTrigger } from '@camera.ui/sdk';
import { Relay, RtspServerSink } from '@seydx/rtsp';

import {
  cameraLight,
  EufyAudioSensor,
  EufyBatteryInfo,
  EufyCameraSwitch,
  EufyLightControl,
  EufyLockControl,
  EufyMotionSensor,
  EufyObjectSensor,
  EufyPtzControl,
  EufySecuritySystem,
  EufySirenControl,
} from './sensors.js';
import { ownsMotor } from './lenses.js';
import { EufyLiveSource } from './stream.js';
import { EufyTalkback, TALKBACK_ADVERTISE } from './talkback.js';
import { trackingSettings } from './tracking.js';
import { batteryLevel, errorMessage, lensOptions } from './utils.js';

import type { CameraDevice, DeviceStorage, LoggerService, Sensor, SnapshotInterface, StreamingInterface } from '@camera.ui/sdk';
import type { AnyDeviceEvent, Device } from '@mega-yfue/eufy-sdk';
import type { Logger } from '@seydx/rtsp';
import type { BindableSensor } from './sensors.js';
import type { EufyCameraStorage, EufyContext, StreamMode } from './types.js';

const RTSP_URL_ATTEMPTS = 2;
// a recording shows up in the station's list after its push, how long after is not measured
const RECORDING_PUSH_GRACE_MS = 120_000;
const VIEW_SUFFIX = /^(.+):view(\d+)$/;
const DETECTION_EVENTS = new Set<AnyDeviceEvent['eventName']>([
  'motion',
  'personDetected',
  'strangerDetected',
  'vehicleDetected',
  'petDetection',
  'dogDetected',
  'soundDetected',
  'cryingDetected',
  'doorbellPress',
]);

class CameraDeviceImplementations implements StreamingInterface, SnapshotInterface {
  constructor(private readonly camera: EufyCamera) {}

  public async streamUrl(_sourceId: string): Promise<string> {
    return this.camera.getStreamUrl();
  }

  public async snapshot(_sourceId: string, forceNew?: boolean): Promise<ArrayBuffer | undefined> {
    return this.camera.getSnapshot(forceNew);
  }
}

export class EufyCamera {
  private readonly logger: LoggerService;
  private readonly bindables: BindableSensor[] = [];

  private device?: Device;
  private context?: EufyContext;
  private storage?: DeviceStorage<EufyCameraStorage>;
  private implemented = false;
  private queue: Promise<void> = Promise.resolve();
  private relay?: Relay;
  private relayReady?: Promise<RtspServerSink>;
  private talkback?: EufyTalkback;
  private motionSensor?: EufyMotionSensor;
  private objectSensor?: EufyObjectSensor;
  private audioSensor?: EufyAudioSensor;
  private batteryInfo?: EufyBatteryInfo;
  private doorbellTrigger?: DoorbellTrigger;
  private lightControl?: EufyLightControl;
  private sirenControl?: EufySirenControl;
  private ptzControl?: EufyPtzControl;
  private focus?: Focus;
  private s4Frame?: S4Frame;
  private reportedViews?: readonly number[];
  private cameraSwitch?: EufyCameraSwitch;
  private securitySystem?: EufySecuritySystem;
  private lockControl?: EufyLockControl;
  private lastDetectionAt = 0;

  constructor(
    public readonly cameraDevice: CameraDevice,
    public readonly sn: string,
    public readonly view: number,
    private readonly hasSiblingView: () => boolean = () => false,
  ) {
    this.logger = cameraDevice.logger;
    if (view === 0 && sn.startsWith('T8172'))
      this.focus = new Focus(
        cameraDevice,
        () => this.device,
        () =>
          this.storage?.values.s4AllLenses === true &&
          !this.hasSiblingView() &&
          this.streamMode === 'p2p' &&
          !!this.s4Frame &&
          Date.now() - this.s4Frame.at < 20000 &&
          Math.abs(this.s4Frame.width / this.s4Frame.height - 8 / 9) < 0.04,
      );
  }

  public bind(device: Device, context: EufyContext): Promise<void> {
    return this.serialize(async () => {
      await this.detach();
      this.device = device;
      this.context = context;
      try {
        this.storage ??= this.createStorage(device);
        if (!this.implemented) {
          await this.cameraDevice.implement(new CameraDeviceImplementations(this));
          this.implemented = true;
        }
        await this.addSensors(device, context);
        for (const sensor of this.bindables) {
          sensor.device = device;
          sensor.sync();
        }
        this.lockControl?.refresh();
        if (this.streamMode === 'p2p') await this.ensureRelay();
        await this.cameraDevice.connect();
        this.focus?.start();
      } catch (error) {
        await this.detach();
        throw error;
      }
    });
  }

  public unbind(): Promise<void> {
    return this.serialize(() => this.detach());
  }

  public get boundDevice(): Device | undefined {
    return this.device;
  }

  public refreshSensors(): Promise<void> {
    return this.serialize(async () => {
      if (this.device && this.context) await this.addSensors(this.device, this.context);
    });
  }

  public release(): Promise<void> {
    return this.serialize(async () => {
      if (this.streamMode === 'rtsp') await this.withdrawRtsp();
      await this.detach();
    });
  }

  public async getStreamUrl(): Promise<string> {
    const device = this.requireDevice();
    if (this.streamMode === 'rtsp') return this.getRtspUrl(device);
    const server = await this.ensureRelay();
    return `${server.url}#timeout=30`;
  }

  public async getSnapshot(forceNew?: boolean): Promise<ArrayBuffer | undefined> {
    const device = this.device;
    const camera = device?.camera?.();
    if (!device || !camera) return undefined;

    // event pictures show the main lens
    if (!forceNew && this.view === 0) {
      const image = (await this.recordedImage(device)) ?? (await this.storedImage(device));
      if (image) return toArrayBuffer(image);
    }

    // a fresh still wakes a battery camera, only an explicit request may pay for that
    if (!camera.snapshotLive || (!forceNew && this.context?.client.powerTierOf(device.sn) === 'battery')) return undefined;

    try {
      const shot = await camera.snapshotLive(lensOptions(device, this.view, this.storage?.values.s4AllLenses));
      return toArrayBuffer(shot.jpeg);
    } catch (error) {
      this.logger.warn(`Could not capture a snapshot: ${errorMessage(error)}`);
      return undefined;
    }
  }

  public handleEvent(event: AnyDeviceEvent): void {
    if (DETECTION_EVENTS.has(event.eventName)) this.lastDetectionAt = Date.now();
    switch (event.eventName) {
      case 'motion':
        this.motionSensor?.pulse();
        break;
      case 'personDetected':
      case 'strangerDetected':
        this.objectSensor?.pulse('person');
        break;
      case 'vehicleDetected':
        this.objectSensor?.pulse('vehicle');
        break;
      case 'petDetection':
      case 'dogDetected':
        this.objectSensor?.pulse('animal');
        break;
      case 'soundDetected':
        this.audioSensor?.pulse();
        break;
      case 'cryingDetected':
        this.audioSensor?.pulse('baby_cry');
        break;
      case 'doorbellPress':
        this.doorbellTrigger?.trigger();
        break;
      case 'batteryAlert':
        if (event.state === 'low') this.batteryInfo?.reportLow();
        break;
      case 'alarm':
        this.securitySystem?.handleAlarm(event);
        break;
      case 'propertyChanged':
      case 'armingModeChanged':
      case 'cameraEnabledChanged':
      case 'lockState':
        for (const sensor of this.bindables) sensor.sync();
        break;
    }
  }

  public handleRecording(): void {
    // in home mode a HomeBase S1 Pro pushes nothing, its event list is the only trace of the event
    if (Date.now() - this.lastDetectionAt < RECORDING_PUSH_GRACE_MS) return;
    this.motionSensor?.pulse();
  }

  private get streamMode(): StreamMode {
    if (!this.device || !this.offersRtsp(this.device)) return 'p2p';
    return this.storage?.values.streamMode ?? 'p2p';
  }

  private serialize(fn: () => Promise<void>): Promise<void> {
    const run = this.queue.then(fn, fn);
    this.queue = run.catch(() => undefined);
    return run;
  }

  private async detach(): Promise<void> {
    await this.focus?.stop();
    this.s4Frame = undefined;
    const wasBound = this.device !== undefined;
    await this.stopRelay();
    this.device = undefined;
    this.context = undefined;
    for (const sensor of this.bindables) sensor.device = undefined;
    if (wasBound) await this.cameraDevice.disconnect().catch(() => undefined);
  }

  private requireDevice(): Device {
    if (!this.device) throw new Error(`${this.cameraDevice.name} is not connected to Eufy`);
    return this.device;
  }

  private async recordedImage(device: Device): Promise<Buffer | undefined> {
    try {
      return await this.context?.history.latestImage(device.sn);
    } catch (error) {
      if (this.context?.debug) this.logger.debug(`No event picture from the HomeBase: ${errorMessage(error)}`);
      return undefined;
    }
  }

  private async storedImage(device: Device): Promise<Buffer | undefined> {
    const camera = device.camera?.();
    if (!camera?.snapshotStored) return undefined;
    try {
      return await camera.snapshotStored();
    } catch (error) {
      if (this.context?.debug) this.logger.debug(`No stored snapshot: ${errorMessage(error)}`);
      return undefined;
    }
  }

  private offersRtsp(device: Device): boolean {
    return this.view === 0 && device.rtsp?.()?.publish !== undefined;
  }

  private async addSensors(device: Device, context: EufyContext): Promise<void> {
    const camera = device.camera?.();
    const batteryPowered = context.client.powerTierOf(device.sn) === 'battery';
    const reported = camera?.views?.();
    if (reported?.length) this.reportedViews = [...reported];
    const views = this.reportedViews;
    const combined = device.sn.startsWith('T8172') && this.view === 0 && this.storage?.values.s4AllLenses === true;
    const ownsPtz = combined ? !this.hasSiblingView() : ownsMotor(this.view, views);
    // A late sensor list can identify the primary view as fixed after the first bind.
    if (this.ptzControl && !ownsPtz) {
      const previous = this.ptzControl;
      await this.cameraDevice.removeSensor(previous.id);
      previous.device = undefined;
      const index = this.bindables.indexOf(previous);
      if (index >= 0) this.bindables.splice(index, 1);
      this.ptzControl = undefined;
    }
    if (ownsPtz && !this.ptzControl && device.ptz?.()) {
      this.ptzControl = await this.addBindable(new EufyPtzControl(device, this.logger, batteryPowered, () => this.focus?.paused() ?? false));
    }
    if (this.view > 0) return;

    this.motionSensor ??= await this.add(new EufyMotionSensor('Eufy Motion'));
    this.objectSensor ??= await this.add(new EufyObjectSensor('Eufy Object'));

    if (!this.audioSensor && camera?.soundDetection !== undefined) {
      this.audioSensor = await this.add(new EufyAudioSensor('Eufy Audio'));
    }

    if (!this.batteryInfo && batteryLevel(device) !== undefined) {
      this.batteryInfo = await this.addBindable(new EufyBatteryInfo(device));
    }

    if (!this.doorbellTrigger && device.has('doorbell')) {
      this.doorbellTrigger = await this.add(new DoorbellTrigger('Eufy Doorbell'));
    }

    if (!this.lightControl && device.light?.()?.on) {
      this.lightControl = await this.addBindable(new EufyLightControl(device, this.logger, cameraLight));
    }

    if (!this.sirenControl && device.siren?.()?.trigger) {
      this.sirenControl = await this.addBindable(new EufySirenControl(device, this.logger));
    }

    // the sdk leaves out on and off where it does not know the power wire
    if (!this.cameraSwitch && camera?.enabled !== undefined && camera.on !== undefined) {
      this.cameraSwitch = await this.addBindable(new EufyCameraSwitch(device, this.logger));
    }

    // a HomeBase owns the guard mode of its cameras, that one is adopted as a standalone sensor
    if (!this.securitySystem && device.arming?.() && device.stationSn === device.sn) {
      this.securitySystem = await this.addBindable(new EufySecuritySystem(device, this.logger));
    }

    // a SmartDrop lid can only be opened and reports no state
    const lock = device.lock?.();
    if (!this.lockControl && (lock?.lock || lock?.locked !== undefined || lock?.refreshStatus)) {
      this.lockControl = await this.addBindable(new EufyLockControl(device, this.logger, 'Eufy Lock'));
    }
  }

  private async add<T extends Sensor<any, any, any>>(sensor: T): Promise<T> {
    await this.cameraDevice.addSensor(sensor);
    return sensor;
  }

  private async addBindable<T extends Sensor<any, any, any> & BindableSensor>(sensor: T): Promise<T> {
    await this.add(sensor);
    this.bindables.push(sensor);
    return sensor;
  }

  private ensureRelay(): Promise<RtspServerSink> {
    const device = this.requireDevice();
    this.relayReady ??= this.startRelay(device, this.context!).catch((error: unknown) => {
      this.relayReady = undefined;
      throw error;
    });
    return this.relayReady;
  }

  private async startRelay(device: Device, context: EufyContext): Promise<RtspServerSink> {
    const logger = this.createRelayLogger(context);
    const talkback = new EufyTalkback(device, logger);
    const relay = new Relay({
      source: new EufyLiveSource(
        device,
        this.view,
        context.maxLiveStreamDuration * 1000,
        logger,
        this.storage?.values.s4AllLenses,
        this.view === 0 && device.sn.startsWith('T8172')
          ? (frame) => {
              this.s4Frame = frame;
            }
          : undefined,
      ),
      idleTimeout: context.client.powerTierOf(device.sn) === 'battery' ? 10_000 : 30_000,
      stallTimeout: 8_000,
      logger,
    });
    relay.on('stop', () => talkback.stop());

    this.relay = relay;
    this.talkback = talkback;

    try {
      const server = await new RtspServerSink(relay, {
        path: 'live',
        backchannel: device.camera?.()?.talkback ? { advertise: { ...TALKBACK_ADVERTISE } } : false,
        sdpTimeout: 30_000,
        logger,
      }).listen();
      server.on('backchannel', (rtp) => talkback.push(rtp));
      server.on('backchannel:stop', () => talkback.stop());
      if (context.debug) this.logger.debug('P2P relay started');
      return server;
    } catch (error) {
      await relay.stop().catch(() => undefined);
      throw error;
    }
  }

  private async stopRelay(): Promise<void> {
    const ready = this.relayReady;
    const relay = this.relay;
    const talkback = this.talkback;
    this.relayReady = undefined;
    this.relay = undefined;
    this.talkback = undefined;

    await talkback?.stop();
    const server = await ready?.catch(() => undefined);
    await server?.shutdown().catch(() => undefined);
    await relay?.stop().catch(() => undefined);
  }

  private async getRtspUrl(device: Device): Promise<string> {
    // publishes on demand and returns the credentials in force, a cold station can miss the first window
    for (let attempt = 0; attempt < RTSP_URL_ATTEMPTS; attempt++) {
      const url = await this.context?.client.reportedRtspUrl(device.sn);
      if (url) return url;
    }
    throw new Error(`${device.name} did not report an RTSP address`);
  }

  private async withdrawRtsp(): Promise<void> {
    try {
      await this.device?.rtsp?.()?.withdraw?.();
    } catch (error) {
      this.logger.warn(`Could not withdraw the RTSP stream: ${errorMessage(error)}`);
    }
  }

  private onStreamModeChanged(mode: StreamMode): Promise<void> {
    return this.serialize(async () => {
      this.logger.log(`Stream mode set to ${mode === 'rtsp' ? 'RTSP' : 'P2P'}`);
      if (mode === 'rtsp') {
        await this.stopRelay();
      } else {
        await this.withdrawRtsp();
        if (this.device) await this.ensureRelay();
      }
    });
  }

  private createRelayLogger(context: EufyContext): Logger {
    return {
      log: (...args) => this.logger.log(...args),
      warn: (...args) => this.logger.warn(...args),
      error: (...args) => this.logger.error(...args),
      debug: (...args) => {
        if (context.debug) this.logger.debug(...args);
      },
    };
  }

  private createStorage(device: Device): DeviceStorage<EufyCameraStorage> {
    const tracking = trackingSettings(device, this.view, () => this.requireDevice());
    if (this.focus && this.view === 0) tracking.push(...this.focus.fields(), ...hardwareFields(() => this.requireDevice(), this.logger));
    tracking.push(
      ...s4Quality(
        device,
        this.view,
        () => this.requireDevice(),
        () => this.s4Frame,
      ),
    );
    if (this.view === 0 && device.sn.startsWith('T8172')) {
      tracking.push({
        type: 'boolean',
        key: 's4AllLenses',
        title: 'S4 native all-lens stream',
        description: 'Request all lenses on one P2P stream. Layout depends on firmware. Leave separate lens feeds unused in this mode.',
        store: true,
        defaultValue: false,
        onSet: async (enabled: boolean) =>
          this.serialize(async () => {
            if (enabled && this.hasSiblingView()) throw Error('Remove the separate S4 lens before enabling combined mode');
            if (!this.device || this.streamMode !== 'p2p') return;
            await this.cameraDevice.disconnect();
            try {
              await this.stopRelay();
              await this.ensureRelay();
              if (this.context) await this.addSensors(this.device, this.context);
            } finally {
              await this.cameraDevice.connect();
            }
          }),
      });
    }
    if (!this.offersRtsp(device)) return this.cameraDevice.createStorage<EufyCameraStorage>(tracking);

    return this.cameraDevice.createStorage<EufyCameraStorage>([
      ...tracking,
      {
        type: 'string',
        key: 'streamMode',
        title: 'Stream Mode',
        description: 'How camera.ui gets the stream from the camera.',
        enum: ['p2p', 'rtsp'],
        enumLabels: { p2p: 'P2P', rtsp: 'RTSP' },
        enumDescriptions: { p2p: 'Works for every camera.', rtsp: 'Needs mains power, and a HomeBase serves only one camera over RTSP.' },
        defaultValue: 'p2p',
        required: false,
        store: true,
        onSet: async (mode: StreamMode) => this.onStreamModeChanged(mode),
      },
    ]);
  }
}

export function cameraNativeId(sn: string, view: number): string {
  return view === 0 ? sn : `${sn}:view${view}`;
}

export function parseCameraNativeId(nativeId: string): { sn: string; view: number } {
  const match = VIEW_SUFFIX.exec(nativeId);
  return match ? { sn: match[1], view: Number(match[2]) } : { sn: nativeId, view: 0 };
}

export function cameraName(name: string, view: number): string {
  return view === 0 ? name : `${name} Lens ${view + 1}`;
}

function toArrayBuffer(data: Buffer): ArrayBuffer {
  return Uint8Array.from(data).buffer;
}
