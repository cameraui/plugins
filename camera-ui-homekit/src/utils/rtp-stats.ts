import type { RtcpReceiverInfo, RtpPacket } from 'werift';

export interface RtpSenderState {
  timestamp: number;
  wallclock: number;
  firstWallclock: number;
  packets: number;
  frames: number;
  octets: number;
}

export function recordRtpPacket(state: RtpSenderState | undefined, rtp: RtpPacket): RtpSenderState {
  const wallclock = Date.now();
  return {
    timestamp: rtp.header.timestamp,
    wallclock,
    firstWallclock: state?.firstWallclock ?? wallclock,
    packets: (state?.packets ?? 0) + 1,
    frames: (state?.frames ?? 0) + (rtp.header.marker ? 1 : 0),
    octets: (state?.octets ?? 0) + rtp.payload.length,
  };
}

export interface RtcpReceiverStats {
  rrCount: number;
  packetsLost: number;
  rttSumMs: number;
  rttCount: number;
  pliCount: number;
  requestedBitrate: number;
  requestedBitrateMax: number;
}

const RTCP_TMMBR = 205;
const TMMBR_FORMAT = 3;

export function createReceiverStats(): RtcpReceiverStats {
  return {
    rrCount: 0,
    packetsLost: 0,
    rttSumMs: 0,
    rttCount: 0,
    pliCount: 0,
    requestedBitrate: 0,
    requestedBitrateMax: 0,
  };
}

export function recordRtcpPackets(stats: RtcpReceiverStats, rtcp: Buffer): void {
  for (let offset = 0; offset + 4 <= rtcp.length; offset += (rtcp.readUInt16BE(offset + 2) + 1) * 4) {
    if (rtcp[offset + 1] === RTCP_TMMBR && (rtcp[offset] & 0x1f) === TMMBR_FORMAT && offset + 20 <= rtcp.length) {
      recordRequestedBitrate(stats, rtcp.readUInt32BE(offset + 16));
    }
  }
}

function recordRequestedBitrate(stats: RtcpReceiverStats, entry: number): void {
  // RFC 5104: 6 bit exponent, 17 bit mantissa, 9 bit packet overhead
  const bitrate = ((entry >>> 9) & 0x1ffff) * 2 ** (entry >>> 26);
  stats.requestedBitrate = bitrate;
  stats.requestedBitrateMax = Math.max(stats.requestedBitrateMax, bitrate);
}

export function cumulativePacketsLost(report: RtcpReceiverInfo): number {
  // signed 24-bit field, duplicated packets push it below zero
  return (report.packetsLost << 8) >> 8;
}

export function recordReceiverReport(stats: RtcpReceiverStats, report: RtcpReceiverInfo): void {
  stats.rrCount++;
  stats.packetsLost = Math.max(stats.packetsLost, cumulativePacketsLost(report));

  if (report.lsr > 0) {
    const rttMs = (((ntpMiddle32(Date.now()) - report.lsr - report.dlsr) >>> 0) / 65536) * 1000;
    if (rttMs >= 0 && rttMs < 10_000) {
      stats.rttSumMs += rttMs;
      stats.rttCount++;
    }
  }
}

const NTP_EPOCH_OFFSET_S = 2208988800;

export function ntpMiddle32(wallclockMs: number): number {
  return Math.round((wallclockMs / 1000 + NTP_EPOCH_OFFSET_S) * 65536) >>> 0;
}

export function ntpTimestamp(wallclockMs: number): bigint {
  const seconds = wallclockMs / 1000 + NTP_EPOCH_OFFSET_S;
  const whole = Math.floor(seconds);
  const fraction = Math.round((seconds - whole) * 0xffffffff);
  return (BigInt(whole) << 32n) | BigInt(fraction);
}
