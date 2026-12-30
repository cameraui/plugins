import type { EufyMega, PersistedSession } from '@mega-yfue/eufy-sdk';
import type { StationHistory } from './history.js';

export type StreamMode = 'p2p' | 'rtsp';

export interface EufyCameraStorage {
  streamMode?: StreamMode;
  s4AllLenses?: boolean;
}

export interface StorageValues {
  debug?: boolean;
  username?: string;
  password?: string;
  country?: string;
  maxLiveStreamDuration?: number;
  ignoreDevices?: string[];
  captcha?: string;
  captchaCode?: string;
  twoFactorCode?: string;
  session?: StoredSession;
}

export interface StoredSession {
  account: string;
  session: PersistedSession;
}

export interface EufyContext {
  readonly client: EufyMega;
  readonly history: StationHistory;
  readonly debug: boolean;
  readonly maxLiveStreamDuration: number;
}
