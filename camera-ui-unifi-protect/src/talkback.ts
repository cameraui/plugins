import { PassThrough } from 'node:stream';

import { BackchannelTranscoder, RtspServerSink } from '@seydx/rtsp';

import type { LoggerService } from '@camera.ui/sdk';
import type { BackchannelFormat } from '@seydx/rtsp';
import type { Camera, ProtectCameraConfig, TalkbackSession } from 'unifi-protect';

const TALKBACK_ADVERTISE: BackchannelFormat = { codec: 'opus', payloadType: 111, clockRate: 48000, channels: 2 };

export function hasTalkback(config: ProtectCameraConfig): boolean {
  return config.featureFlags.hasSpeaker && config.talkbackSettings.typeFmt === 'aac';
}

export class ProtectTalkback {
  private server?: Promise<RtspServerSink>;
  private transcoder?: BackchannelTranscoder;
  private audio?: PassThrough;
  private sending?: Promise<void>;

  constructor(
    private readonly camera: () => Camera,
    private readonly logger: LoggerService,
  ) {}

  public async url(): Promise<string> {
    this.server ??= this.listen().catch((error: unknown) => {
      this.server = undefined;
      throw error;
    });
    return (await this.server).url;
  }

  public async close(): Promise<void> {
    const server = this.server;
    this.server = undefined;
    await this.stop();
    await (await server?.catch(() => undefined))?.shutdown();
  }

  private async listen(): Promise<RtspServerSink> {
    const server = await new RtspServerSink(undefined, { path: 'talk', backchannel: { advertise: { ...TALKBACK_ADVERTISE } }, logger: this.logger }).listen();
    server.on('backchannel', (rtp) => this.push(rtp));
    server.on('backchannel:stop', () => this.stop());
    return server;
  }

  private push(rtp: Buffer): void {
    if (!this.transcoder) this.begin();
    this.transcoder?.push(rtp);
  }

  private begin(): void {
    const { samplingRate, channels } = this.camera().config.talkbackSettings;
    // protect hands every message to the speaker as one datagram, so each ADTS frame stays a message of its own
    const audio = new PassThrough({ objectMode: true });
    this.audio = audio;
    this.transcoder = new BackchannelTranscoder({
      from: { ...TALKBACK_ADVERTISE },
      to: { codec: 'aac', sampleRate: samplingRate, channels, format: 'adts' },
      output: (frame) => {
        if (audio.writable) audio.write(frame);
      },
      onError: (error) => this.logger.error('Talkback transcoding failed:', error),
      logger: this.logger,
    });

    try {
      this.transcoder.start();
    } catch (error) {
      this.logger.error('Talkback transcoder did not start:', error);
      return;
    }
    this.sending = this.send(audio);
  }

  private async send(audio: PassThrough): Promise<void> {
    let session: TalkbackSession | undefined;
    try {
      session = await this.camera().talkback();
      await session.send(audio);
    } catch (error) {
      audio.destroy();
      this.logger.warn(`Talkback to the speaker failed: ${error.message}`);
    } finally {
      await session?.close().catch(() => undefined);
    }
  }

  private async stop(): Promise<void> {
    const { transcoder, audio, sending } = this;
    this.transcoder = undefined;
    this.audio = undefined;
    this.sending = undefined;

    transcoder?.close();
    audio?.end();
    await sending;
  }
}
