import { PTZCapability, PTZControl } from '@camera.ui/sdk';

import { clamp } from './utils.js';

import type { LoggerService, PTZDirection, PTZPosition, PTZRelativeMove } from '@camera.ui/sdk';
import type { Camera, ProtectCameraConfig, ProtectPtzAxisRange } from 'unifi-protect';
import type { CameraRequest } from './types.js';

interface ProtectPreset {
  slot: number;
  name?: string;
}

interface ProtectPosition {
  steps: { pan: number; tilt: number; zoom: number };
}

const HOME_SLOT = -1;
const SETTLE_POLL_MS = 500;
const SETTLE_MAX_POLLS = 20;
// protect takes speeds and viewport points in thousandths
const SCALE = 1000;
const VIEWPORT_CENTER = 500;

export class ProtectPtz extends PTZControl {
  private slots = new Map<string, number>();
  private settleTimer?: NodeJS.Timeout;

  constructor(
    private readonly camera: () => Camera,
    private readonly request: CameraRequest,
    private readonly logger: LoggerService,
  ) {
    super('Protect PTZ');
  }

  public async refreshPresets(): Promise<void> {
    const [presets, home] = await Promise.all([this.read<ProtectPreset[]>('/ptz/preset'), this.read<ProtectPreset>('/ptz/home')]);
    if (!presets) return;

    this.slots = new Map();
    for (const preset of presets.sort((a, b) => a.slot - b.slot)) {
      const name = preset.name && !this.slots.has(preset.name) ? preset.name : `Preset ${preset.slot + 1}`;
      this.slots.set(name, preset.slot);
    }
    this.setPresets([...this.slots.keys()]);

    const capabilities = axisCapabilities(this.camera().config);
    if (this.slots.size) capabilities.push(PTZCapability.Presets);
    if (home) capabilities.push(PTZCapability.Home);
    if (capabilities.join() !== this.capabilities.join()) this.capabilities = capabilities;
  }

  override async setVelocity(velocity: PTZDirection | undefined): Promise<void> {
    if (!velocity) return;
    const stop = velocity.panSpeed === 0 && velocity.tiltSpeed === 0 && velocity.zoomSpeed === 0;
    await this.move('continuous', { x: speed(velocity.panSpeed), y: speed(velocity.tiltSpeed), z: speed(velocity.zoomSpeed) });

    await super.setVelocity(velocity);
    if (stop) {
      this.settle();
    } else {
      clearTimeout(this.settleTimer);
      this.setMoving(true);
    }
  }

  override async setRelativeMove(move: PTZRelativeMove): Promise<void> {
    // protect centres the view on a point of the viewport: y grows downwards, z 1000 zooms in 2x and 250 out 2x
    const point = { x: viewport(move.panDelta), y: viewport(-move.tiltDelta), ...(move.zoomDelta && { z: zoomPoint(move.zoomDelta) }) };
    await this.move('center', point);
    await super.setRelativeMove(move);
    this.settle();
  }

  override async setTargetPreset(name: string | undefined): Promise<void> {
    if (!name) return;
    const slot = this.slots.get(name);
    if (slot === undefined) throw new Error(`UniFi Protect has no PTZ preset named ${name}`);
    await this.goto(slot);
    await super.setTargetPreset(name);
  }

  override async setPosition(position: PTZPosition): Promise<void> {
    // camera.ui asks for home with the origin, protect has no absolute move
    if (position.pan || position.tilt || position.zoom) throw new Error('UniFi Protect cameras move to presets and by direction, not to a position');
    await this.goto(HOME_SLOT);
    await super.setPosition(position);
  }

  protected override onStart(): void {
    this.capabilities = axisCapabilities(this.camera().config);
    this.refreshPresets();
    this.readPosition();
  }

  protected override onStop(): void {
    clearTimeout(this.settleTimer);
  }

  private async goto(slot: number): Promise<void> {
    await this.send(`/ptz/goto/${slot}`);
    this.settle();
  }

  private move(type: 'continuous' | 'center', payload: Record<string, number>): Promise<void> {
    return this.send('/move', { type, payload });
  }

  private async send(path: string, payload?: object): Promise<void> {
    try {
      await this.request(path, 'POST', payload);
    } catch (error) {
      this.logger.warn(`PTZ command to UniFi Protect failed: ${error.message}`);
      throw error;
    }
  }

  private settle(polls = 0, previous?: PTZPosition): void {
    // protect reports no motion, the camera counts as moving until two reads of its position match
    clearTimeout(this.settleTimer);
    this.setMoving(true);
    this.settleTimer = setTimeout(async () => {
      const position = await this.readPosition();
      const still = !position || (previous && samePosition(position, previous));
      if (still || polls >= SETTLE_MAX_POLLS) {
        this.setMoving(false);
        return;
      }
      this.settle(polls + 1, position);
    }, SETTLE_POLL_MS);
  }

  private async readPosition(): Promise<PTZPosition | undefined> {
    const reading = await this.read<ProtectPosition>('/ptz/position');
    if (!reading) return;
    const { steps } = reading;
    const { isThirdPartyCamera, featureFlags } = this.camera().config;
    // a third party camera reports its onvif position, already normalized
    const position = isThirdPartyCamera
      ? { pan: clamp(steps.pan, -1, 1), tilt: clamp(steps.tilt, -1, 1), zoom: clamp(steps.zoom, 0, 1) }
      : { pan: share(steps.pan, featureFlags.pan) * 2 - 1, tilt: share(steps.tilt, featureFlags.tilt) * 2 - 1, zoom: share(steps.zoom, featureFlags.zoom) };
    await super.setPosition(position);
    return position;
  }

  private async read<T>(path: string): Promise<T | undefined> {
    try {
      return (await this.request(path, 'GET')).json<T>();
    } catch (error) {
      this.logger.debug(`UniFi Protect did not answer ${path}: ${error.message}`);
    }
  }
}

function axisCapabilities(config: ProtectCameraConfig): PTZCapability[] {
  // protect moves a third party camera by onvif at one speed and has no axis ranges or centring for it
  if (config.isThirdPartyCamera) return [PTZCapability.Pan, PTZCapability.Tilt, PTZCapability.Zoom, PTZCapability.VelocityControl];
  const { pan, tilt, zoom } = config.featureFlags;
  const capabilities: PTZCapability[] = [];
  if (hasRange(pan)) capabilities.push(PTZCapability.Pan);
  if (hasRange(tilt)) capabilities.push(PTZCapability.Tilt);
  if (hasRange(zoom)) capabilities.push(PTZCapability.Zoom);
  if (capabilities.length) capabilities.push(PTZCapability.VelocityControl, PTZCapability.RelativeMove);
  return capabilities;
}

function hasRange(axis: ProtectPtzAxisRange): boolean {
  const { min, max } = axis.steps;
  return min !== null && max !== null && max > min;
}

function share(value: number, axis: ProtectPtzAxisRange): number {
  const { min, max } = axis.steps;
  if (min === null || max === null || max <= min) return 0;
  return clamp((value - min) / (max - min), 0, 1);
}

function speed(value: number): number {
  return Math.round(clamp(value, -1, 1) * SCALE);
}

function viewport(delta: number): number {
  return Math.round(VIEWPORT_CENTER + clamp(delta, -0.5, 0.5) * SCALE);
}

function zoomPoint(delta: number): number {
  return Math.round(clamp(VIEWPORT_CENTER * 2 ** delta, 0, SCALE));
}

function samePosition(a: PTZPosition, b: PTZPosition): boolean {
  return a.pan === b.pan && a.tilt === b.tilt && a.zoom === b.zoom;
}
