export interface PluginStorageValues {
  bridgePin: string;
  bridgePortOverride: number;
  bridgeAdvertiseAddress?: string;
  bridgeRepublishId: string;
  bridgeAdvertiser: string;
  bridgeDevices?: Record<string, BridgedDeviceIdentity>;
  televisions?: Record<string, TelevisionIdentity>;
  seenInstanceId?: string;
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
