import type { CameraDevice, DetectionEvent, JsonSchema } from '@camera.ui/sdk';
import type { Device } from '@mega-yfue/eufy-sdk';

export function centeredPerson(event: DetectionEvent): boolean {
  const people = event.segments.flatMap((s) => s.detections).filter((d) => d.label === 'person');
  if (people.length !== 1) return false;
  const p = people[0];
  // Only the middle of the movable lower half is safe for a tighter crop.
  return (
    p.maxCount === 1 &&
    p.score >= 0.8 &&
    p.moving === true &&
    p.alert !== false &&
    !!p.path &&
    Math.abs(p.path.exitX - 0.5) <= 0.12 &&
    Math.abs(p.path.exitY - 0.75) <= 0.07
  );
}

export class Focus {
  private hold = 0;
  private busy = false;
  private last = 0;
  private timer?: NodeJS.Timeout;
  private sub?: { dispose(): void };
  private nextAuto = 0;
  private autoUntil = 0;
  private generation = 0;
  private manualZoom = false;
  constructor(
    private camera: CameraDevice,
    private current: () => Device | undefined,
    private stacked: () => boolean,
  ) {}

  public paused(): boolean {
    return this.busy || Date.now() < this.hold;
  }

  public info() {
    const motor = this.current()?.ptz?.();
    return {
      rotate: !!motor?.rotate,
      zoom: !!motor?.zoom,
      autoUntil: this.autoUntil,
      holdUntil: this.hold,
      autoZoomed: !!this.timer,
      pointAim: false,
      variableStep: !!motor?.rotate,
      hybridZoom: !!motor?.zoom,
    };
  }

  private available() {
    return this.camera.connected && !this.camera.disabled && !this.camera.privacy.enabled && this.stacked();
  }

  public start() {
    this.sub?.dispose();
    this.sub = this.camera.onDetectionEvent?.subscribe(({ type, event }) => {
      if (type === 'segment-start' || type === 'segment-update') void this.follow(event).catch(() => this.camera.logger.warn('S4 automatic zoom failed'));
    });
  }

  public async stop() {
    this.sub?.dispose();
    this.sub = undefined;
    this.autoUntil = 0;
    this.generation++;
    await this.restore();
  }

  private async restore() {
    if (!this.timer) return;
    clearTimeout(this.timer);
    this.timer = undefined;
    const motor = this.current()?.ptz?.();
    if (!motor?.zoom) return;
    try {
      await motor.zoom(1);
    } catch {
      this.camera.logger.warn('S4 automatic zoom reset failed. Select 1x manually.');
    }
  }

  private async follow(event: DetectionEvent) {
    const now = Date.now();
    if (now >= this.autoUntil || this.manualZoom || this.timer || this.paused() || now < this.nextAuto || this.camera.snooze || !this.available()) return;
    const motor = this.current()?.ptz?.();
    if (!motor?.zoom || !(this.camera.ptzAutotrack?.enabled || motor.motionTracking === true)) return;
    if (!centeredPerson(event) || Math.abs(now - event.lastUpdate) > 4000) return;
    this.busy = true;
    const gen = this.generation;
    this.nextAuto = now + 30000;
    try {
      await motor.zoom(3);
      if (gen !== this.generation) {
        await motor.zoom(1);
        return;
      }
      this.timer = setTimeout(() => {
        if (!this.busy) void this.restore();
        else this.timer = setTimeout(() => void this.restore(), 1000);
      }, 8000);
      this.camera.logger.log('S4 moving person • 3x requested for 8s');
    } finally {
      this.busy = false;
    }
  }

  public async command(payload: unknown) {
    if (!payload || typeof payload !== 'object') throw new Error('S4 stacked camera unavailable');
    const op = (payload as { action?: string }).action;
    if (op === 'aimCancel') return;
    if (op === 'aim' || op === 'pointAim') throw Error('Quick Focus unavailable: native coordinate command not verified');
    if (op !== 'autoOff' && op !== 'wide' && !this.available()) throw new Error('Require a recent stacked feed');
    const motor = this.current()?.ptz?.();
    if (!motor || this.busy || Date.now() - this.last < 360) throw new Error('S4 motor unavailable or busy');
    this.busy = true;
    this.last = Date.now();
    try {
      if (op === 'autoOff') {
        this.autoUntil = 0;
        await this.restore();
        return;
      }
      if (op === 'autoOn' && motor.zoom && !this.manualZoom) {
        if (!this.camera.ptzAutotrack?.enabled && motor.motionTracking !== true) throw new Error('No active tracker');
        this.autoUntil = Date.now() + 3600000;
        return;
      }
      if (op === 'wide' || op === 'tele' || op === 'hybrid5' || op === 'hybrid8' || op === 'aimWide') {
        if (!motor.zoom) throw new Error('S4 zoom unsupported');
        const zoom = { wide: 1, aimWide: 1, tele: 3, hybrid5: 5, hybrid8: 8 }[op];
        await motor.zoom(zoom);
        clearTimeout(this.timer);
        this.timer = undefined;
        this.manualZoom = zoom !== 1;
        if (op === 'aimWide') this.hold = Date.now() + 15000;
        this.autoUntil = 0;
        return;
      }
      if (op !== 'left' && op !== 'right' && op !== 'up' && op !== 'down') throw new Error('Invalid S4 action');
      const requested = (payload as { step?: unknown }).step;
      const step = requested === undefined ? 1 : requested;
      if (typeof step !== 'number' || !Number.isFinite(step) || step < 0.35 || step > 1.25) throw Error('Invalid S4 step size');
      this.hold = Date.now() + 15000;
      await this.restore();
      await motor.rotate(op, step);
    } finally {
      this.busy = false;
    }
  }

  public fields(): JsonSchema[] {
    return [
      {
        type: 'string',
        key: 's4FocusStatus',
        title: 'S4 motor capabilities',
        description: 'Reported controls and temporary manual override.',
        store: false,
        readonly: true,
        onGet: async () => JSON.stringify(this.info()),
      },
      {
        type: 'submit',
        key: 's4Focus',
        title: 'S4 Focus status',
        description: 'Check the control panel connection.',
        onClick: async (payload: unknown) => {
          if (!payload || typeof payload !== 'object' || !('action' in payload)) return { toast: { type: 'info', message: 'Use the S4 live camera controls to aim.' } };
          const action = (payload as { action?: string }).action;
          const measure = ['wide', 'tele', 'hybrid5', 'hybrid8', 'aimWide', 'left', 'right', 'up', 'down'].includes(action ?? '');
          const started = performance.now();
          let completed = false;
          try {
            await this.command(payload);
            completed = true;
            return { toast: { type: 'success', message: 'S4 command sent' } };
          } finally {
            if (measure)
              this.camera.logger.log('S4 control timing: ' + action + ' ' + Math.round(performance.now() - started) + 'ms ' + (completed ? 'dispatched' : 'failed'));
          }
        },
      },
    ];
  }
}
