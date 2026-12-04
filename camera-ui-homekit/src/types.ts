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
  serviceNames?: ServiceNames;
  seenInstanceId?: string;
}
