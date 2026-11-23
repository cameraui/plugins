import { BatteryCapability, BatteryInfo, ChargingState, DoorbellTrigger, LightControl, MotionSensor, SirenControl } from '@camera.ui/sdk';

import type { LoggerService } from '@camera.ui/sdk';
import type { RingCamera } from './ring-client-api.js';

interface Unsubscribable {
  unsubscribe(): void;
}

export class RingMotionSensor extends MotionSensor {
  private ringCamera: RingCamera;
  private subscriptions: Unsubscribable[] = [];

  constructor(ringCamera: RingCamera) {
    super('Ring Motion');
    this.ringCamera = ringCamera;
  }

  protected override onStart(): void {
    this.subscriptions.push(
      this.ringCamera.onMotionDetected.subscribe((motionDetected) => {
        this.reportDetections(motionDetected);
      }),
    );
  }

  protected override onStop(): void {
    this.subscriptions.forEach((sub) => sub.unsubscribe());
    this.subscriptions = [];
  }
}

export class RingBatteryInfo extends BatteryInfo {
  private ringCamera: RingCamera;
  private subscriptions: Unsubscribable[] = [];

  constructor(ringCamera: RingCamera) {
    super('Ring Battery');
    this.ringCamera = ringCamera;
    this.capabilities = [BatteryCapability.Charging, BatteryCapability.LowBattery];
  }

  protected override onStart(): void {
    this.updateFromRingCamera();

    this.subscriptions.push(
      this.ringCamera.onData.subscribe(() => {
        this.updateFromRingCamera();
      }),
    );
  }

  protected override onStop(): void {
    this.subscriptions.forEach((sub) => sub.unsubscribe());
    this.subscriptions = [];
  }

  private updateFromRingCamera(): void {
    this.setLevel(this.ringCamera.batteryLevel ?? 100);
    this.setCharging(this.ringCamera.isCharging ? ChargingState.Charging : ChargingState.NotCharging);
    this.setLow(this.ringCamera.hasLowBattery);
  }
}

export class RingLightControl extends LightControl {
  private ringCamera: RingCamera;
  private subscriptions: Unsubscribable[] = [];

  constructor(
    ringCamera: RingCamera,
    private readonly logger: LoggerService,
  ) {
    super('Ring Light');
    this.ringCamera = ringCamera;
  }

  protected override onStart(): void {
    if (this.ringCamera.data.led_status) {
      if (this.ringCamera.data.led_status === 'on') {
        super.setOn();
      } else {
        super.setOff();
      }
    }

    this.subscriptions.push(
      this.ringCamera.onData.subscribe((data) => {
        if (data.led_status) {
          if (data.led_status === 'on') {
            super.setOn();
          } else {
            super.setOff();
          }
        }
      }),
    );
  }

  protected override onStop(): void {
    this.subscriptions.forEach((sub) => sub.unsubscribe());
    this.subscriptions = [];
  }

  override async setOn(): Promise<void> {
    try {
      await this.ringCamera.setLight(true);
      await super.setOn();
    } catch (error) {
      this.logger.error('Could not turn on the Ring light:', error);
    }
  }

  override async setOff(): Promise<void> {
    try {
      await this.ringCamera.setLight(false);
      await super.setOff();
    } catch (error) {
      this.logger.error('Could not turn off the Ring light:', error);
    }
  }
}

export class RingSirenControl extends SirenControl {
  private ringCamera: RingCamera;
  private subscriptions: Unsubscribable[] = [];

  constructor(
    ringCamera: RingCamera,
    private readonly logger: LoggerService,
  ) {
    super('Ring Siren');
    this.ringCamera = ringCamera;
  }

  protected override onStart(): void {
    if (this.ringCamera.data.siren_status) {
      if (this.ringCamera.data.siren_status.seconds_remaining > 0) {
        super.setActive();
      } else {
        super.setInactive();
      }
    }

    this.subscriptions.push(
      this.ringCamera.onData.subscribe((data) => {
        if (data.siren_status) {
          if (data.siren_status.seconds_remaining > 0) {
            super.setActive();
          } else {
            super.setInactive();
          }
        }
      }),
    );
  }

  protected override onStop(): void {
    this.subscriptions.forEach((sub) => sub.unsubscribe());
    this.subscriptions = [];
  }

  override async setActive(): Promise<void> {
    try {
      await this.ringCamera.setSiren(true);
      await super.setActive();
    } catch (error) {
      this.logger.error('Could not turn on the Ring siren:', error);
    }
  }

  override async setInactive(): Promise<void> {
    try {
      await this.ringCamera.setSiren(false);
      await super.setInactive();
    } catch (error) {
      this.logger.error('Could not turn off the Ring siren:', error);
    }
  }
}

export class RingDoorbellTrigger extends DoorbellTrigger {
  private ringCamera: RingCamera;
  private subscriptions: Unsubscribable[] = [];

  constructor(ringCamera: RingCamera) {
    super('Ring Doorbell');
    this.ringCamera = ringCamera;
  }

  protected override onStart(): void {
    // the SDK resets the doorbell trigger itself after a short delay
    this.subscriptions.push(
      this.ringCamera.onDoorbellPressed.subscribe(() => {
        this.trigger();
      }),
    );
  }

  protected override onStop(): void {
    this.subscriptions.forEach((sub) => sub.unsubscribe());
    this.subscriptions = [];
  }
}
