import { PassThrough } from 'node:stream';

import { BackchannelTranscoder, RtspServerSink } from '@seydx/rtsp';

import type { LoggerService } from '@camera.ui/sdk';
import type { BackchannelFormat } from '@seydx/rtsp';
import type { Camera, TalkbackSession } from 'unifi-protect';

const TALKBACK_ADVERTISE: BackchannelFormat = { codec: 'opus', payloadType: 111, clockRate: 48000, channels: 2 };

export class ProtectTalkback {
  private server?: Promise<RtspServerSink>;
  private transcoder?: BackchannelTranscoder;
  private forward?: (rtp: Buffer) => void;
  private pending?: Buffer[];
  private audio?: PassThrough;
  private sending?: Promise<void>;

  constructor(
    private readonly camera: () => Camera,
    private readonly direct: () => boolean,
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
    if (!this.audio) this.begin();
    if (this.forward) this.forward(rtp);
    else this.pending?.push(rtp);
  }

  private begin(): void {
    // one message per chunk: protect hands each ADTS frame to the speaker as one datagram, an opus session takes one packet per message
    const audio = new PassThrough({ objectMode: true });
    this.audio = audio;
    this.pending = [];
    this.sending = this.send(audio, this.direct());
  }

  private async send(audio: PassThrough, direct: boolean): Promise<void> {
    let session: TalkbackSession | undefined;
    try {
      session = await this.camera().talkback(direct ? { audio: 'opus' } : {});
      if (!audio.writable) return;
      // opening the session switches the camera's codec, the rate it plays is only known now
      this.forward = direct ? (rtp) => write(audio, rtpPayload(rtp)) : this.transcode(audio, session.samplingRate);
      for (const rtp of this.pending ?? []) this.forward(rtp);
      this.pending = undefined;
      await session.send(audio);
    } catch (error) {
      if (this.audio === audio) this.pending = undefined;
      audio.destroy();
      this.logger.warn(`Talkback to the speaker failed: ${error.message}`);
    } finally {
      await session?.close().catch(() => undefined);
    }
  }

  private transcode(audio: PassThrough, sampleRate: number): (rtp: Buffer) => void {
    const transcoder = new BackchannelTranscoder({
      from: { ...TALKBACK_ADVERTISE },
      to: { codec: 'aac', sampleRate, channels: this.camera().config.talkbackSettings.channels, format: 'adts' },
      output: (frame) => write(audio, frame),
      onError: (error) => this.logger.error('Talkback transcoding failed:', error),
      logger: this.logger,
    });
    transcoder.start();
    this.transcoder = transcoder;
    return (rtp) => transcoder.push(rtp);
  }

  private async stop(): Promise<void> {
    const { transcoder, audio, sending } = this;
    this.transcoder = undefined;
    this.forward = undefined;
    this.pending = undefined;
    this.audio = undefined;
    this.sending = undefined;

    transcoder?.close();
    audio?.end();
    await sending;
  }
}

function write(audio: PassThrough, chunk: Uint8Array): void {
  if (audio.writable && chunk.length) audio.write(chunk);
}

function rtpPayload(rtp: Buffer): Buffer {
  let offset = 12 + 4 * (rtp[0] & 0x0f);
  if (rtp[0] & 0x10) offset += 4 + 4 * rtp.readUInt16BE(offset + 2);
  const padding = rtp[0] & 0x20 ? rtp[rtp.length - 1] : 0;
  return rtp.subarray(offset, rtp.length - padding);
}
