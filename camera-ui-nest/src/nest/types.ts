export interface NestDevice {
  name: string;
  type: string;
  traits: Record<string, any>;
  parentRelations?: { parent: string; displayName: string }[];
}

export interface NestEvent {
  eventSessionId: string;
  eventId?: string;
  previewUrl?: string;
}

export interface NestEventMessage {
  eventId: string;
  timestamp: string;
  eventThreadState?: 'STARTED' | 'UPDATED' | 'ENDED';
  resourceUpdate?: {
    name: string;
    events?: Record<string, NestEvent>;
  };
  relationUpdate?: {
    type: 'CREATED' | 'UPDATED' | 'DELETED';
    subject: string;
    object: string;
  };
}

export const NestEventType = {
  Motion: 'sdm.devices.events.CameraMotion.Motion',
  Person: 'sdm.devices.events.CameraPerson.Person',
  Sound: 'sdm.devices.events.CameraSound.Sound',
  Chime: 'sdm.devices.events.DoorbellChime.Chime',
} as const;

export const NestTrait = {
  Motion: 'sdm.devices.traits.CameraMotion',
  Person: 'sdm.devices.traits.CameraPerson',
  Sound: 'sdm.devices.traits.CameraSound',
  Chime: 'sdm.devices.traits.DoorbellChime',
  EventImage: 'sdm.devices.traits.CameraEventImage',
} as const;

const MODELS: Record<string, string> = {
  'sdm.devices.types.CAMERA': 'Camera',
  'sdm.devices.types.DOORBELL': 'Doorbell',
  'sdm.devices.types.DISPLAY': 'Display',
};

export function deviceIdOf(device: NestDevice): string {
  return idFromName(device.name);
}

export function idFromName(name: string): string {
  return name.split('/').pop() ?? name;
}

export function displayNameOf(device: NestDevice): string {
  // google leaves customName empty when the device keeps its room name
  const customName: string | undefined = device.traits['sdm.devices.traits.Info']?.customName;
  if (customName) return customName;
  return device.parentRelations?.[0]?.displayName ?? modelOf(device);
}

export function modelOf(device: NestDevice): string {
  return MODELS[device.type] ?? 'Camera';
}

export function hasLiveStream(device: NestDevice): boolean {
  return hasTrait(device, 'sdm.devices.traits.CameraLiveStream');
}

export function hasTrait(device: NestDevice, trait: string): boolean {
  return trait in device.traits;
}

export function streamProtocolsOf(device: NestDevice): string[] {
  return device.traits['sdm.devices.traits.CameraLiveStream']?.supportedProtocols ?? [];
}
