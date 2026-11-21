export interface PluginStorageValues {
  bridgePin: string;
  bridgePortOverride: number;
  bridgeAdvertiseAddress?: string;
  bridgeRepublishId: string;
  bridgeAdvertiser: string;
  bridgeDevices?: Record<string, BridgedDeviceIdentity>;
  seenInstanceId?: string;
}

export interface BridgedDeviceIdentity {
  seed: string;
  anchor?: string;
}

export interface CameraStorageValues {
  accessoryPin: string;
  accessoryPortOverride: number;
  advertiseAddress?: string;
  republishId: string;
  useHardwareAcceleration: boolean;
  useHardwareAccelerationForRecording: boolean;
  forceLegacyPath: boolean;
  allowTranscodingForMobileData: boolean;
  alwaysTranscode: boolean;
  streamAsRequested: boolean;
  alwaysTranscodeForRecording: boolean;
  advertiser: string;
  seenInstanceId?: string;
}
