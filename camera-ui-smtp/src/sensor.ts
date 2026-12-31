import { MotionSensor } from '@camera.ui/sdk';

import type { CameraDevice, JsonSchema } from '@camera.ui/sdk';

export interface SMTPSensorStorageValues {
  email: string;
  onText?: string;
  offText?: string;
}

export class SMTPMotionSensor extends MotionSensor<SMTPSensorStorageValues> {
  private endTimer?: NodeJS.Timeout;

  constructor(private readonly cameraDevice: CameraDevice) {
    super('SMTP Motion');
  }

  get storageSchema(): JsonSchema[] {
    return [
      {
        type: 'string',
        key: 'email',
        title: 'Email Address',
        format: 'email',
        description: 'The email address that triggers motion. The SMTP server accepts any username and domain.',
        placeholder: 'camera@camera.ui',
        store: true,
        required: true,
      },
      {
        type: 'string',
        key: 'onText',
        title: 'Motion On Text',
        description: 'Text pattern that triggers motion. Leave empty to trigger on any email.',
        placeholder: 'motion detected',
        store: true,
        required: false,
      },
      {
        type: 'string',
        key: 'offText',
        title: 'Motion Off Text',
        description: "Text pattern that ends motion. Without such an email, motion ends after the camera's motion timeout.",
        placeholder: 'motion cleared',
        store: true,
        required: false,
      },
    ];
  }

  get email(): string {
    return this.storage.values.email;
  }

  get onText(): string | undefined {
    return this.storage.values.onText;
  }

  get offText(): string | undefined {
    return this.storage.values.offText;
  }

  public startMotion(): void {
    this.stopTimer();
    this.reportDetections(true);
    this.endTimer = setTimeout(() => this.endMotion(), this.cameraDevice.detectionSettings.motion.timeout * 1000);
  }

  public endMotion(): void {
    this.stopTimer();
    this.reportDetections(false);
  }

  public stopTimer(): void {
    clearTimeout(this.endTimer);
  }
}
