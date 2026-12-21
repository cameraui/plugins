import { BackchannelTranscoder } from '@seydx/rtsp';
import { Encoder } from 'node-av/api';
import { AV_CHANNEL_LAYOUT_MONO, AV_CODEC_FLAG_GLOBAL_HEADER, AV_PROFILE_AAC_ELD, AV_SAMPLE_FMT_S16, FF_ENCODER_LIBFDK_AAC } from 'node-av/constants';
import { Frame } from 'node-av/lib';

import type { Device, TalkbackHandle } from '@mega-yfue/eufy-sdk';
import type { BackchannelFormat, Logger } from '@seydx/rtsp';

export const TALKBACK_ADVERTISE: BackchannelFormat = { codec: 'pcm_alaw', payloadType: 8, clockRate: 8000, channels: 1 };

const SAMPLE_RATE = 16000;
const TALKBACK_TARGET = { codec: 'libfdk_aac', sampleRate: SAMPLE_RATE, format: 'adts', bitRate: 32000 } as const;
const TALKBACK_PCM = { codec: 'pcm_s16le', sampleRate: SAMPLE_RATE, channels: 1, format: 's16le' } as const;
const ELD_FRAME_SAMPLES = 512;
const ELD_FRAME_BYTES = ELD_FRAME_SAMPLES * 2;
const MAX_PENDING_PACKETS = 200; // about 4 s of 20 ms packets while the speaker opens

export class EufyTalkback {
  private transcoder?: BackchannelTranscoder;
  private eld?: EldEncoder;
  private handle?: TalkbackHandle;
  private opening?: Promise<void>;
  private pending: Buffer[] = [];
  private session = 0;

  constructor(
    private readonly device: Device,
    private readonly logger: Logger,
  ) {}

  public push(rtp: Buffer): void {
    if (this.transcoder) {
      this.transcoder.push(rtp);
      return;
    }
    if (this.pending.length < MAX_PENDING_PACKETS) this.pending.push(rtp);
    this.opening ??= this.open().finally(() => (this.opening = undefined));
  }

  public async stop(): Promise<void> {
    const handle = this.handle;
    this.release();
    await handle?.stop().catch(() => undefined);
  }

  private release(): void {
    this.session++;
    this.pending = [];
    this.transcoder?.close();
    this.eld?.close();
    this.transcoder = undefined;
    this.eld = undefined;
    this.handle = undefined;
  }

  private async open(): Promise<void> {
    const session = this.session;
    const talkback = this.device.camera?.()?.talkback;
    if (!talkback) {
      this.logger.warn?.(`${this.device.name} has no speaker, two-way audio is not available`);
      return;
    }

    try {
      const handle = await talkback();
      if (session !== this.session) {
        await handle.stop();
        return;
      }

      handle.on('error', (error) => this.logger.warn?.(`Talkback on ${this.device.name}: ${error.message}`));
      handle.on('stop', () => {
        if (this.handle === handle) this.release();
      });

      this.handle = handle;
      this.transcoder = this.createTranscoder(handle);
      const pending = this.pending;
      this.pending = [];
      for (const rtp of pending) this.transcoder.push(rtp);
    } catch (error) {
      this.pending = [];
      this.logger.error?.(`Could not start talkback on ${this.device.name}:`, error);
    }
  }

  private createTranscoder(handle: TalkbackHandle): BackchannelTranscoder {
    // eufy's app sends ELD with SBR, node-av's fdk-aac has no SBR, so plain ELD is the closest it can send
    const eld = handle.codec === 'aac-eld' ? new EldEncoder((unit) => handle.write(unit)) : undefined;
    this.eld = eld;

    const transcoder = new BackchannelTranscoder({
      from: { ...TALKBACK_ADVERTISE },
      to: eld ? { ...TALKBACK_PCM } : { ...TALKBACK_TARGET, channels: handle.channels },
      output: (chunk) => (eld ? eld.push(chunk) : handle.write(chunk)),
      onError: (error) => this.logger.error?.('Talkback transcoding failed:', error),
      logger: this.logger,
    });
    try {
      transcoder.start();
    } catch (error) {
      // stays unstarted until talkback goes idle, a retry per packet would only repeat the error
      this.logger.error?.('Talkback transcoder did not start:', error);
    }
    return transcoder;
  }
}

class EldEncoder {
  private readonly encoder = Encoder.createSync(FF_ENCODER_LIBFDK_AAC, {
    bitrate: TALKBACK_TARGET.bitRate,
    configure: (context) => {
      context.profile = AV_PROFILE_AAC_ELD;
      // raw access units, fdk-aac refuses ELD in ADTS
      context.setFlags(AV_CODEC_FLAG_GLOBAL_HEADER);
    },
  });

  private buffered = Buffer.alloc(0);
  private pts = 0n;

  constructor(private readonly output: (unit: Buffer) => void) {}

  public push(pcm: Buffer): void {
    this.buffered = Buffer.concat([this.buffered, pcm]);
    while (this.buffered.length >= ELD_FRAME_BYTES) {
      const frame = Frame.fromAudioBuffer(this.buffered.subarray(0, ELD_FRAME_BYTES), {
        nbSamples: ELD_FRAME_SAMPLES,
        format: AV_SAMPLE_FMT_S16,
        sampleRate: SAMPLE_RATE,
        channelLayout: AV_CHANNEL_LAYOUT_MONO,
        pts: this.pts,
        timeBase: { num: 1, den: SAMPLE_RATE },
      });
      this.buffered = this.buffered.subarray(ELD_FRAME_BYTES);
      this.pts += BigInt(ELD_FRAME_SAMPLES);
      try {
        for (const packet of this.encoder.encodeAllSync(frame)) {
          if (packet.data) this.output(Buffer.from(packet.data));
          packet.free();
        }
      } finally {
        frame.free();
      }
    }
  }

  public close(): void {
    this.encoder.close();
  }
}
