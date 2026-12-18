import type { TierSize } from './camera/tierStreams.js';

export interface PluginStorageValues {
  bridgePin: string;
  bridgePortOverride: number;
  bridgeAdvertiseAddress?: string;
  bridgeRepublishId: string;
  bridgeAdvertiser: string;
  bridgeDevices?: Record<string, BridgedDeviceIdentity>;
  televisions?: Record<string, TelevisionIdentity>;
  televisionInputs?: Record<string, TelevisionInputs>;
  hiddenZones?: string[];
  serviceNames?: ServiceNames;
  seenInstanceId?: string;
  tierSizes?: Record<string, TierSize>;
}

export interface BridgedDeviceIdentity {
  seed: string;
  anchor?: string;
}

export interface TelevisionIdentity {
  address: string;
  pin: string;
  republishId: string;
  seenInstanceId?: string;
}

export interface TelevisionInput {
  id: number;
  hidden?: boolean;
  name?: string;
}

export type TelevisionInputs = Record<string, TelevisionInput>;

export interface ServiceName {
  name: string;
  replaces: string;
}

export type ServiceNames = Record<string, ServiceName>;

export type HomeKitPath = 'secure-video' | 'classic';

export type Transcoding = 'when-needed' | 'always' | 'as-requested' | 'never';

export type TranscodingKey = 'transcodingHigh' | 'transcodingMid' | 'transcodingLow';

export interface CameraStorageValues {
  accessoryPin: string;
  accessoryPortOverride: number;
  advertiseAddress?: string;
  republishId: string;
  useHardwareAcceleration: boolean;
  useHardwareAccelerationForRecording: boolean;
  path?: HomeKitPath;
  forceLegacyPath?: boolean;
  transcodingHigh: Transcoding;
  transcodingMid: Transcoding;
  transcodingLow: Transcoding;
  allowHighRemoteBitrate: boolean;
  hapDebug: boolean;
  alwaysTranscodeForRecording: boolean;
  alwaysTranscode?: boolean;
  streamAsRequested?: boolean;
  allowTranscodingForMobileData?: boolean;
  advertiser: string;
  serviceNames?: ServiceNames;
  seenInstanceId?: string;
  tierSizes?: Record<string, TierSize>;
}
