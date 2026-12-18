import { Characteristic, HDSProtocolError, HDSProtocolSpecificErrorReason, Service } from '../hap.js';
import { getHdsReason } from '../utils/utils.js';
import { RecordingSession } from './recordingSession.js';

import type { CameraDevice, LoggerService } from '@camera.ui/sdk';
import type { Accessory, CameraRecordingConfiguration, CameraRecordingDelegate, RecordingPacket } from '../hap.js';
import type { CameraAccessory } from './accessory.js';

export class RecordingDelegate implements CameraRecordingDelegate {
  private readonly logPrefix = '[HKSV]';
  private readonly recordingSession: RecordingSession;

  private activeStreamId?: number;
  private logger: LoggerService;

  constructor(
    private cameraAccessory: CameraAccessory,
    private accessory: Accessory,
    private cameraDevice: CameraDevice,
  ) {
    this.logger = this.cameraDevice.logger;
    this.recordingSession = new RecordingSession(this.cameraAccessory, this.cameraDevice, this.logger);
  }

  public updateRecordingActive(active: boolean): void {
    this.recordingSession.updateRecordingActive(active);

    if (!active) {
      this.accessory.getService(Service.MotionSensor)?.getCharacteristic(Characteristic.MotionDetected).updateValue(false);
    }
  }

  public updateRecordingConfiguration(configuration?: CameraRecordingConfiguration): void {
    this.recordingSession.updateRecordingConfiguration(configuration);
  }

  public refreshPrebuffer(): void {
    this.recordingSession.refreshPrebuffer();
  }

  public resumePrebuffer(): void {
    this.recordingSession.resumePrebuffer();
  }

  public async *handleRecordingStreamRequest(streamId: number, signal?: AbortSignal): AsyncGenerator<RecordingPacket> {
    if (this.activeStreamId !== undefined) {
      this.logger.warn(this.logPrefix, `Recording ${streamId} rejected, recording ${this.activeStreamId} still runs`);
      throw new HDSProtocolError(HDSProtocolSpecificErrorReason.BUSY);
    }

    this.activeStreamId = streamId;
    this.logger.log(this.logPrefix, `Recording ${streamId} started`);

    const startTime = Date.now();
    let packetCount = 0;
    let isFirstPacket = true;

    try {
      let pending: Buffer | undefined;

      for await (const buffer of this.recordingSession.getRecordingStream(signal)) {
        if (isFirstPacket) {
          const elapsed = ((Date.now() - startTime) / 1000).toFixed(2);
          this.logger.debug(this.logPrefix, `Initialization fragment sent after ${elapsed}s`);
          isFirstPacket = false;
        }

        packetCount++;

        if (pending !== undefined) {
          yield { data: pending, isLast: false };
        }
        pending = buffer;
      }

      if (pending !== undefined) {
        yield { data: pending, isLast: true };
      }

      const segments = Math.max(0, packetCount - 1);
      const seconds = ((Date.now() - startTime) / 1000).toFixed(1);
      this.logger.log(this.logPrefix, `Recording ${streamId} ended: ${segments} ${segments === 1 ? 'segment' : 'segments'} in ${seconds}s`);
    } catch (error) {
      this.logger.error(this.logPrefix, `Recording ${streamId} failed:`, error);
      throw new HDSProtocolError(HDSProtocolSpecificErrorReason.UNEXPECTED_FAILURE);
    } finally {
      this.cleanup(streamId);
    }
  }

  public acknowledgeStream(streamId: number): void {
    this.logger.debug(this.logPrefix, `Recording ${streamId} acknowledged`);

    if (this.activeStreamId === streamId) {
      this.cleanup(streamId);
    }
  }

  public closeRecordingStream(streamId: number, reason?: HDSProtocolSpecificErrorReason): void {
    const line = `Recording ${streamId} closed by the hub: ${getHdsReason(reason)}`;
    if (reason === undefined || reason === HDSProtocolSpecificErrorReason.NORMAL) {
      this.logger.debug(this.logPrefix, line);
    } else {
      this.logger.log(this.logPrefix, line);
    }

    if (this.activeStreamId === streamId) {
      this.recordingSession.closeCurrentRecording();
      this.cleanup(streamId);
    }
  }

  public async stop(): Promise<void> {
    this.logger.debug(this.logPrefix, 'Stopping recording delegate');
    await this.recordingSession.stop();
    this.cleanup(this.activeStreamId);
  }

  private cleanup(streamId?: number): void {
    if (streamId !== undefined && this.activeStreamId === streamId) {
      this.activeStreamId = undefined;
    }
  }
}
