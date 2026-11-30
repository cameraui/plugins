import { AccessMethod, AccessResult, AccessTrigger, AudioSensor, DoorbellTrigger, FaceSensor, LicensePlateSensor, MotionSensor, ObjectSensor } from '@camera.ui/sdk';

import { NIGHT_VISION, PHYSICAL_CHIME, ProtectCameraSwitch, ProtectDoorLock, ProtectFlashlight, ProtectLux, STATUS_LIGHT, WELCOME_LIGHT } from './cameraControls.js';
import { sendRequest } from './console.js';
import { ProtectDisplay } from './controls.js';
import { AUDIO_EVENT_TYPE, audioDetections, faceDetections, hasObjectLabels, isObjectEvent, objectDetections, plateDetections } from './detections.js';
import { ProtectPtz } from './ptz.js';
import { ProtectTalkback } from './talkback.js';

import type { CameraConfig, CameraDevice, CameraRole } from '@camera.ui/sdk';
import type { AuthMethod, Camera, ProtectCameraChannelConfig, ProtectCameraConfig, ProtectResponse, Transport } from 'unifi-protect';
import type { CameraSwitchSpec } from './cameraControls.js';
import type { LcdPreset } from './controls.js';
import type { ActiveEvent, ProtectAuthMetadata, ProtectEventPayload } from './types.js';

const RTSPS_PORT = 7441;
const PACKAGE_CHANNEL = 'Package Camera';
const PACKAGE_SUFFIX = ':package';
const STREAM_ROLES: CameraRole[] = ['high-resolution', 'mid-resolution', 'low-resolution'];

export function cameraConfig(config: ProtectCameraConfig, packageCamera: boolean): CameraConfig {
  const urls = !packageCamera && config.featureFlags.hasSpeaker ? ['cui://', 'cui://talk'] : ['cui://'];
  return {
    name: cameraName(config, packageCamera),
    nativeId: cameraNativeId(config.id, packageCamera),
    type: config.featureFlags.isDoorbell && !packageCamera ? 'doorbell' : 'camera',
    info: {
      manufacturer: config.isThirdPartyCamera ? undefined : 'Ubiquiti',
      model: config.marketName ?? config.type,
      hardware: config.type,
      serialNumber: config.mac,
      firmwareVersion: config.firmwareVersion ?? undefined,
      supportUrl: 'https://help.ui.com',
    },
    sources: streamChannels(config, packageCamera).map((channel, index) => ({
      name: channel.name,
      role: STREAM_ROLES[Math.min(index, STREAM_ROLES.length - 1)],
      useForSnapshot: false,
      hotMode: false,
      preload: false,
      urls,
    })),
  };
}

export function isOwnExport(config: ProtectCameraConfig): boolean {
  return config.isThirdPartyCamera && Boolean(config.type?.startsWith('camera.ui'));
}

export function cameraName(config: ProtectCameraConfig, packageCamera: boolean): string {
  const name = config.name ?? config.displayName;
  return packageCamera ? `${name} Package Camera` : name;
}

export function cameraNativeId(cameraId: string, packageCamera: boolean): string {
  return packageCamera ? `${cameraId}${PACKAGE_SUFFIX}` : cameraId;
}

export function isPackageCamera(nativeId: string): boolean {
  return nativeId.endsWith(PACKAGE_SUFFIX);
}

export function protectCameraId(nativeId: string): string {
  return isPackageCamera(nativeId) ? nativeId.slice(0, -PACKAGE_SUFFIX.length) : nativeId;
}

export class ProtectCamera {
  private readonly events = new Map<string, ActiveEvent>();
  private readonly switches: ProtectCameraSwitch[] = [];
  private motion?: MotionSensor;
  private objects?: ObjectSensor;
  private plates?: LicensePlateSensor;
  private faces?: FaceSensor;
  private audio?: AudioSensor;
  private doorbell?: DoorbellTrigger;
  private access?: AccessTrigger;
  private display?: ProtectDisplay;
  private lock?: ProtectDoorLock;
  private ptz?: ProtectPtz;
  private readonly talkback: ProtectTalkback;

  constructor(
    public readonly device: CameraDevice,
    private camera: Camera,
    private host: string,
    private transport: Transport,
    private readonly lcdPresets: () => LcdPreset[],
    talkbackDirect: () => boolean,
    private readonly packageCamera: boolean,
  ) {
    this.talkback = new ProtectTalkback(() => this.camera, talkbackDirect, device.logger);
  }

  public async attach(): Promise<void> {
    await this.device.implement({
      streamUrl: (sourceId: string) => this.streamUrl(sourceId),
      snapshot: () => this.snapshot(),
      talkUrl: () => this.talkback.url(),
    });
    if (this.packageCamera) await this.device.addSensor(new ProtectFlashlight(() => this.camera, this.device.logger, 'Protect Flashlight'));
    else await this.addSensors();
    await this.enableRtsp();
    this.sync(true);
    this.syncControls();
  }

  public async rebind(camera: Camera, host: string, transport: Transport): Promise<void> {
    this.camera = camera;
    this.host = host;
    this.transport = transport;
    this.clearEvents();
    await this.enableRtsp();
    this.sync(true);
    this.syncControls();
    this.ptz?.refreshPresets();
  }

  public onPresetsChanged(): void {
    this.ptz?.refreshPresets();
  }

  public release(): Promise<void> {
    return this.talkback.close();
  }

  public sync(reachable: boolean): void {
    const config = this.camera.peek();
    this.motion?.reportDetections(reachable && Boolean(config?.isMotionDetected));

    const online = reachable && config !== undefined && this.camera.isOnline;
    if (online && !this.device.connected) this.device.connect();
    else if (!online && this.device.connected) this.device.disconnect();
  }

  public onStateChanged(patch: Partial<ProtectCameraConfig>): void {
    if ('isMotionDetected' in patch) this.motion?.reportDetections(Boolean(patch.isMotionDetected));
    if ('isConnected' in patch || 'state' in patch) this.sync(true);
    this.syncControls();
  }

  public syncControls(): void {
    const config = this.camera.peek();
    if (!config) return;
    this.display?.sync(config.lcdMessage, this.lcdPresets());
    this.lock?.sync(config);
    for (const control of this.switches) control.sync(config);
  }

  public onAuth(method: AuthMethod, metadata: ProtectAuthMetadata | undefined, userName: (ulpId: string) => string | undefined): void {
    // protect sends no identity for a finger or card it does not know
    const ulpId = (method === 'nfc' ? metadata?.nfc : metadata?.fingerprint)?.ulpId;
    const attempt = { method: method === 'nfc' ? AccessMethod.Nfc : AccessMethod.Fingerprint };
    if (ulpId) this.access?.report(AccessResult.Granted, { ...attempt, user: userName(ulpId) });
    else this.access?.report(AccessResult.Denied, attempt);
  }

  public onEventAdded(eventId: string, payload: ProtectEventPayload): boolean {
    const type = payload.type ?? '';
    if (type === 'ring') {
      this.doorbell?.trigger();
      return false;
    }
    if (!isObjectEvent(type) && type !== AUDIO_EVENT_TYPE) return false;

    this.events.set(eventId, { type, smartDetectTypes: [], thumbnails: [] });
    return this.onEventUpdated(eventId, payload);
  }

  public onEventUpdated(eventId: string, payload: ProtectEventPayload): boolean {
    const event = this.events.get(eventId);
    if (!event) return false;

    if (payload.end) {
      this.events.delete(eventId);
    } else {
      if (payload.smartDetectTypes) event.smartDetectTypes = payload.smartDetectTypes;
      const { detectedThumbnails, licensePlate } = payload.metadata ?? {};
      if (detectedThumbnails) event.thumbnails = detectedThumbnails;
      if (licensePlate?.name) event.plate = { text: licensePlate.name, confidence: licensePlate.confidenceLevel };
    }
    this.report();
    return this.events.has(eventId);
  }

  public clearEvents(): void {
    if (!this.events.size) return;
    this.events.clear();
    this.report();
  }

  private async streamUrl(sourceId: string): Promise<string> {
    const source = this.device.sources.find((candidate) => candidate._id === sourceId);
    const channel = this.camera.config.channels.find((candidate) => source && sourceKey(candidate.name) === sourceKey(source.name));
    if (!channel?.rtspAlias) {
      const message = `UniFi Protect offers no RTSP stream for ${source?.name ?? sourceId}, turn on RTSP for this camera in UniFi Protect`;
      this.device.logger.error(message);
      throw new Error(message);
    }
    return `rtspx://${this.host}:${RTSPS_PORT}/${channel.rtspAlias}`;
  }

  private async snapshot(): Promise<ArrayBuffer | undefined> {
    const jpeg = await this.camera.snapshot({ packageCamera: this.packageCamera });
    return jpeg.byteLength ? Uint8Array.from(jpeg).buffer : undefined;
  }

  private request(path: string, method: 'GET' | 'POST', payload?: object): Promise<ProtectResponse> {
    return sendRequest(this.transport, this.host, `/api/cameras/${this.camera.id}${path}`, method, payload);
  }

  private async enableRtsp(): Promise<void> {
    const channels = this.camera.config.channels;
    if (channels.every((channel) => channel.isRtspEnabled)) return;
    try {
      await this.camera.update({ channels: channels.map((channel) => ({ ...channel, isRtspEnabled: true })) });
    } catch (error) {
      this.device.logger.warn(`Could not turn on RTSP in UniFi Protect: ${error.message}. Turn it on there, or give the local user full management rights.`);
    }
  }

  private async addSensors(): Promise<void> {
    const config = this.camera.config;
    const { featureFlags } = config;
    const objectTypes = featureFlags.smartDetectTypes;

    await this.device.addSensor((this.motion = new MotionSensor('Protect Motion')));
    if (hasObjectLabels(objectTypes)) await this.device.addSensor((this.objects = new ObjectSensor('Protect Objects')));
    if (objectTypes.includes('licensePlate')) await this.device.addSensor((this.plates = new LicensePlateSensor('Protect License Plates')));
    if (objectTypes.includes('face')) await this.device.addSensor((this.faces = new FaceSensor('Protect Faces')));
    if (featureFlags.smartDetectAudioTypes.length) await this.device.addSensor((this.audio = new AudioSensor('Protect Audio')));
    if (featureFlags.isDoorbell) await this.device.addSensor((this.doorbell = new DoorbellTrigger('Protect Doorbell')));
    if (featureFlags.hasFingerprintSensor || featureFlags.supportNfc) await this.device.addSensor((this.access = new AccessTrigger('Protect Access')));
    if (featureFlags.hasLcdScreen) await this.device.addSensor((this.display = new ProtectDisplay(() => this.camera, this.device.logger, 'Protect Display')));
    if (config.accessDeviceMetadata?.featureFlags.supportUnlock) {
      this.lock = new ProtectDoorLock(
        () => this.camera,
        (path, method, payload) => this.request(path, method, payload),
        this.device.logger,
        'Protect Lock',
      );
      await this.device.addSensor(this.lock);
    }
    if (featureFlags.hasLedStatus) await this.addSwitch('Protect Status Light', STATUS_LIGHT);
    if (supportsWelcomeLight(config)) await this.addSwitch('Protect Welcome Light', WELCOME_LIGHT);
    if (featureFlags.hasLedIr) await this.addSwitch('Protect Night Vision', NIGHT_VISION);
    if (featureFlags.hasChime) await this.addSwitch('Protect Physical Chime', PHYSICAL_CHIME);
    if (featureFlags.hasLuxCheck) await this.device.addSensor(new ProtectLux(() => this.camera, this.device.logger, 'Protect Light Level'));
    if (featureFlags.isPtz) {
      await this.device.addSensor(
        (this.ptz = new ProtectPtz(
          () => this.camera,
          (path, method, payload) => this.request(path, method, payload),
          this.device.logger,
        )),
      );
    }
  }

  private async addSwitch(name: string, spec: CameraSwitchSpec): Promise<void> {
    const control = new ProtectCameraSwitch(() => this.camera, this.device.logger, spec, name);
    this.switches.push(control);
    await this.device.addSensor(control);
  }

  private report(): void {
    const events = [...this.events.values()];
    report(this.objects, objectDetections(events));
    report(this.plates, plateDetections(events));
    report(this.faces, faceDetections(events));
    report(this.audio, audioDetections(events));
  }
}

function sourceKey(name: string): string {
  return name.replace(/ /g, '_').toLowerCase();
}

function streamChannels(config: ProtectCameraConfig, packageCamera: boolean): ProtectCameraChannelConfig[] {
  return config.channels.filter((channel) => channel.enabled && (channel.name === PACKAGE_CHANNEL) === packageCamera);
}

function supportsWelcomeLight(config: ProtectCameraConfig): boolean {
  const { reader } = config.featureFlags as { reader?: { supportWelcomeLed?: boolean } };
  return Boolean(reader?.supportWelcomeLed);
}

function report<T>(sensor: { reportDetections(detected: boolean, detections?: T[]): void } | undefined, detections: T[]): void {
  sensor?.reportDetections(detections.length > 0, detections);
}
