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

export interface TelevisionInput {
  id: number;
  hidden?: boolean;
  name?: string;
}

export type TelevisionInputs = Record<string, TelevisionInput>;

export interface CameraStorageValues {
  accessoryPin: string;
  accessoryPortOverride: number;
  advertiseAddress?: string;
  republishId: string;
  useHardwareAcceleration: boolean;
  useHardwareAccelerationForRecording: boolean;
  forceLegacyPath: boolean;
  directUpload: boolean;
  allowTranscodingForMobileData: boolean;
  alwaysTranscode: boolean;
  streamAsRequested: boolean;
  alwaysTranscodeForRecording: boolean;
  advertiser: string;
  seenInstanceId?: string;
}
