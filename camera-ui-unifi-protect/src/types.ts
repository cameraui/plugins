import type { ProtectResponse } from 'unifi-protect';

export type CameraRequest = (path: string, method: 'GET' | 'POST', payload?: object) => Promise<ProtectResponse>;

export interface StorageValues {
  host: string;
  username: string;
  password: string;
  talkbackDirect?: boolean;
}

export interface ProtectThumbnail {
  type?: string;
  confidence?: number;
  coord?: number[];
}

export interface ProtectEventPayload {
  type?: string;
  camera?: string | null;
  end?: number | null;
  smartDetectTypes?: string[];
  metadata?: {
    detectedThumbnails?: ProtectThumbnail[];
    licensePlate?: { name?: string; confidenceLevel?: number };
  };
}

export interface ProtectAuthMetadata {
  fingerprint?: { ulpId?: string | null };
  nfc?: { ulpId?: string | null };
}

export interface ActiveEvent {
  type: string;
  smartDetectTypes: string[];
  thumbnails: ProtectThumbnail[];
  plate?: { text: string; confidence?: number };
}

export interface ProtectHubInput {
  enable?: string;
  status?: string;
  name?: string | null;
  inputType?: string | null;
}

export interface ProtectHubConfig {
  id: string;
  mac: string;
  name?: string | null;
  displayName?: string;
  marketName?: string;
  type?: string;
  firmwareVersion?: string | null;
  state: string;
  isAdopted: boolean;
  isAlarmHub?: boolean;
  alarmHub?: {
    cover?: { status?: string };
    input?: Record<string, ProtectHubInput>;
  };
}

export interface ProtectSpeakerConfig {
  id: string;
  mac: string;
  name?: string | null;
  displayName?: string;
  marketName?: string;
  type?: string;
  firmwareVersion?: string | null;
  state: string;
  isAdopted: boolean;
  volume: number;
  audioList?: string[];
}

export interface ProtectArmMode {
  status?: string;
  armProfileId?: string | null;
}

export interface ProtectArmProfile {
  id: string;
  name: string;
}
