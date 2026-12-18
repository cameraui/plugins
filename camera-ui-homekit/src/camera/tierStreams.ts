import { CameraVideoQuality, TALKBACK_PAYLOAD_TYPE } from '../hap.js';
import { forcesTranscode, transcodes, transcodingOf } from '../utils/utils.js';
import { sourceRole, viewLabel } from './liveLog.js';

import type { CameraDevice, CameraDeviceSource, Fmp4Session, LoggerService, RtpSession } from '@camera.ui/sdk';
import type { CameraVideoTier, MultiTierStreamingDelegate, TalkbackSink, Talker, TierStream } from '../hap.js';
import type { CameraAccessory } from './accessory.js';

export const TIER_AUDIO_KBPS = 24;
export const LOW_TIER_KBPS = 180; // an Apple Watch away from home shows nothing for a low tier stated above about 225
const AWAY_KBPS = 1800; // a phone on 5G away from home took a tier stated at this, one on LTE may still pass it over

const OPUS_CLOCK_RATE = 48000;

export interface TierSource {
  tierId: number;
  source: CameraDeviceSource;
}

export interface TierSize {
  width: number;
  height: number;
}

export class TierStreams implements MultiTierStreamingDelegate {
  public talkbackStarted?: (talker: Talker) => TalkbackSink | undefined;

  private cameraLogger: LoggerService;

  constructor(
    private cameraAccessory: CameraAccessory,
    private cameraDevice: CameraDevice,
    private tiers: TierSource[],
    private published: CameraVideoTier[],
    talkback: boolean,
  ) {
    this.cameraLogger = cameraDevice.logger;
    if (talkback) {
      this.talkbackStarted = (talker) => this.startTalkback(talker);
    }
  }

  public async tierDemandStarted(stream: TierStream, signal: AbortSignal): Promise<void> {
    const source = this.sourceOf(stream.tier.id);
    const label = `[Tier ${stream.tier.id}] ${sourceRole(source)}`;
    const sound = stream.tier.sound && !source.muted && (source.hasAudio === true || !source.videoCodec);
    const gop = stream.reason === 'view';

    if (gop) stream.flushStartBurst();
    const storage = this.cameraAccessory.cameraStorage.values;
    const transcoding = transcodingOf(this.cameraDevice, storage, source);
    const transcoded = transcodes(this.cameraDevice, storage, source, 'H265');
    const scaled = transcoded && source._id !== this.cameraDevice.streamSource._id;
    const started = performance.now();

    const session = source.createFmp4Session({ video: true, audio: sound, backchannel: false, gop });
    stream.defer(() => session.stop());
    session.onError.subscribe((error) => stream.fail(`${sourceRole(source)}: ${error.message}`));

    const abort = () => session.stop();
    signal.addEventListener('abort', abort, { once: true });

    try {
      await session.startStream({
        hardware: storage.useHardwareAcceleration ? 'auto' : undefined,
        supportedVideoCodecs: ['hevc'],
        supportedAudioCodecs: ['opus'],
        boxMode: true,
        fragDuration: Math.round(1_000_000 / stream.tier.frameRate),
        video: {
          transcode: forcesTranscode(transcoding),
          ...(scaled && { width: stream.tier.width, height: stream.tier.height }),
          ...(transcoding === 'as-requested' && { bitrate: stream.tier.bitrate * 1000 }),
        },
        audio: { encoderOptions: { application: 'lowdelay', b: TIER_AUDIO_KBPS * 1000 } },
        input: { options: { fpsprobesize: 0, ...(gop && { fflags: '-nobuffer' }) } },
      });
    } finally {
      signal.removeEventListener('abort', abort);
    }

    const video = session.videoInfo;
    if (video && video.codec !== 'hevc') {
      stream.fail(`${sourceRole(source)} came out as ${video.codec}, camera.ui needs an update to transcode it to HEVC`);
      return;
    }

    stream.write(await session.initSegment);
    const size = video?.width ? `, ${video.width}x${video.height}` : '';
    const purpose = stream.reason === 'keepRunning' ? 'the camera buffer' : stream.reason === 'view' ? 'a live view' : 'a recording';
    this.cameraLogger.debug(
      `${label} started for ${purpose} in ${Math.round(performance.now() - started)}ms${size}${transcoded ? ', transcoded' : ''}${sound ? ', with sound' : ''}`,
    );

    const asAsked = scaled && video?.width === stream.tier.width && video.height === stream.tier.height;
    if (video?.width && !asAsked) {
      this.cameraAccessory.learnTierSize(source, { width: video.width, height: video.height });
    }

    this.pipe(session, stream, source, label);
  }

  public async viewBitrates(_sensorUUID: string, sessionIdentifier: string): Promise<ReadonlyMap<number, number>> {
    const storage = this.cameraAccessory.cameraStorage.values;
    const stated = await Promise.all(
      this.published.map(async (tier, index) => {
        const source = this.sourceOf(tier.id);
        const transcoded = transcodes(this.cameraDevice, storage, source, 'H265');
        const measured = transcoded ? 0 : await measuredKbps(source);
        const cap = tier.quality === CameraVideoQuality.LOW ? LOW_TIER_KBPS : index === 0 && storage.allowHighRemoteBitrate ? AWAY_KBPS : Infinity;
        return { tier, source, transcoded, measured, kbps: Math.min(measured || tier.bitrate, cap) };
      }),
    );

    const lightest = stated.reduce((least, next) => (next.kbps < least.kbps ? next : least));
    lightest.kbps = Math.min(lightest.kbps, AWAY_KBPS);

    const told = stated.map(({ tier, source, transcoded, measured, kbps }) => {
      const basis = transcoded ? 'transcoded' : !measured ? 'not measured' : measured === kbps ? 'measured' : `measured ${measured}`;
      return `tier ${tier.id} ${sourceRole(source)} at ${kbps} kbit/s (${basis})`;
    });

    this.cameraLogger.log(`[Live] View ${viewLabel(sessionIdentifier)} from away states ${told.join(', ')}`);

    return new Map(stated.map(({ tier, kbps }) => [tier.id, kbps]));
  }

  private sourceOf(id: number): CameraDeviceSource {
    return this.tiers.find(({ tierId }) => tierId === id)!.source;
  }

  private async pipe(session: Fmp4Session, stream: TierStream, source: CameraDeviceSource, label: string): Promise<void> {
    try {
      for await (const box of session.streamBoxes()) {
        stream.write(box);
      }
    } catch (error) {
      this.cameraLogger.debug(`${label} stopped:`, error);
    }
    stream.fail(`${sourceRole(source)} ended`);
  }

  private startTalkback(talker: Talker): TalkbackSink {
    const session: RtpSession = this.cameraDevice.streamSource.createRtpSession({ audio: true, video: false, backchannel: true });
    let ready = false;
    talker.defer(() => session.stop());
    session.onError.subscribe((error) => this.cameraLogger.warn(`Talkback stream error: ${error.message}`));

    session
      .startStream()
      .then(() => session.startBackchannel({ decoderCodec: 'libopus', payloadType: TALKBACK_PAYLOAD_TYPE, clockRate: OPUS_CLOCK_RATE, channels: 1 }))
      .then(() => {
        ready = session.hasBackchannel;
        if (!ready) this.cameraLogger.warn('Camera stream offers no backchannel, talkback dropped');
      })
      .catch((error) => this.cameraLogger.warn('Failed to start talkback', error));

    return {
      write: (packet) => {
        if (ready) session.sendAudioPacket(packet).catch(() => undefined);
      },
    };
  }
}

async function measuredKbps(source: CameraDeviceSource): Promise<number> {
  try {
    return Math.ceil((await source.getVideoBitrate()).maxBitrate / 1000);
  } catch {
    return 0;
  }
}
