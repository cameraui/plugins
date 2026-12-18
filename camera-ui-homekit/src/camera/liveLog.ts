import type { CameraDeviceSource } from '@camera.ui/sdk';

export interface SoundSummary {
  packetsSent: number;
  packetsLost: number;
  reports: number;
}

export interface ViewReception {
  packetsLost: number;
  reports: number;
  roundTrip?: number;
  requestedBitrate?: number;
  sound?: SoundSummary;
}

export interface SentStream {
  name: string;
  fps: number;
  kbps: number;
}

export interface ViewSummary {
  seconds: number;
  firstPicture?: number;
  packetsSent: number;
  keyframeRequests: number;
  reception?: ViewReception;
  fps?: number;
  kbps?: number;
  viewed?: string;
  sent?: SentStream[];
  sentInTurn?: boolean;
}

export function viewLabel(sessionId: string): string {
  return sessionId.replaceAll('-', '').slice(0, 4);
}

export function sourceRole(source: CameraDeviceSource): string {
  return source.role.replace('-resolution', '');
}

export function shortDuration(ms: number): string {
  return ms < 1000 ? `${Math.round(ms)}ms` : `${(ms / 1000).toFixed(1)}s`;
}

export function sendRates(frames: number, octets: number, seconds: number): { fps: number; kbps: number } | undefined {
  if (seconds < 1) return undefined;
  return { fps: frames / seconds, kbps: Math.round((octets * 8) / seconds / 1000) };
}

export function viewEnded(summary: ViewSummary): string {
  const parts: string[] = [];
  if (summary.firstPicture !== undefined) parts.push(`first picture ${shortDuration(summary.firstPicture)}`);
  if (summary.viewed) parts.push(`viewed ${summary.viewed}`);
  const { reception } = summary;
  const requested = reception?.requestedBitrate;
  if (summary.sent && summary.sent.length > 1) {
    const streams = summary.sent.map(({ name, fps, kbps }) => `${name} (${fps.toFixed(1)} fps, ${kbps} kbit/s)`);
    parts.push(`sent ${streams.join(summary.sentInTurn ? ', then ' : ', ')}`);
    if (requested) parts.push(`requested up to ${requested} kbit/s`);
  } else if (summary.fps !== undefined && summary.kbps !== undefined) {
    parts.push(`${summary.fps.toFixed(1)} fps, ${summary.kbps} kbit/s${requested ? ` (requested up to ${requested} kbit/s)` : ''}`);
  }

  if (summary.packetsSent === 0) {
    parts.push('no video sent');
  } else if (reception) {
    parts.push(received(reception, summary.packetsSent, 'video'));
  }
  if (reception?.sound) parts.push(received(reception.sound, reception.sound.packetsSent, 'audio'));

  if (reception?.roundTrip !== undefined) parts.push(`rtt ${reception.roundTrip}ms`);
  if (summary.keyframeRequests > 0) parts.push(`${summary.keyframeRequests} keyframe ${summary.keyframeRequests === 1 ? 'request' : 'requests'}`);
  return `ended after ${Math.round(summary.seconds)}s: ${parts.join(', ')}`;
}

export function bitrateAsked(bitrate: number, sentBitrate?: number): string {
  const sent = sentBitrate === undefined ? '' : `, video ran at ${sentBitrate} kbit/s since the last request`;
  return `HomeKit asks for at most ${bitrate} kbit/s${sent}`;
}

function received({ packetsLost, reports }: { packetsLost: number; reports: number }, sent: number, kind: 'video' | 'audio'): string {
  // without receiver reports loss is unknown, the return path may be blocked
  if (reports === 0) return `${sent} packets for ${kind}, no receiver reports`;
  return `${packetsLost} of ${sent} packets lost for ${kind} (${((Math.max(0, packetsLost) / sent) * 100).toFixed(1)}%)`;
}

export function lossRose(lost: number, packetsLost: number): string {
  return `lost ${lost} more ${lost === 1 ? 'packet' : 'packets'}, ${packetsLost} in total`;
}
