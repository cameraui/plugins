import { clamp } from './utils.js';

import type { BoundingBox, Detection, FaceDetection, LicensePlateDetection, ObjectDetectionLabel, TrackedDetection } from '@camera.ui/sdk';
import type { ActiveEvent, ProtectThumbnail } from './types.js';

interface Sighting {
  box: BoundingBox;
  confidence: number;
}

const FULL_FRAME: BoundingBox = { x: 0, y: 0, width: 1, height: 1 };

const OBJECT_LABELS: Record<string, ObjectDetectionLabel> = {
  person: 'person',
  vehicle: 'vehicle',
  animal: 'animal',
};

const AUDIO_LABELS: Record<string, string> = {
  alrmSmoke: 'smoke_alarm',
  alrmCmonx: 'alarm',
  alrmSiren: 'siren',
  alrmBabyCry: 'baby_cry',
  alrmSpeak: 'speaking',
  alrmBark: 'dog_bark',
  alrmBurglar: 'alarm',
  alrmCarHorn: 'car_horn',
  alrmGlassBreak: 'glass_break',
};

export const AUDIO_EVENT_TYPE = 'smartAudioDetect';

export function isObjectEvent(type: string): boolean {
  return type.startsWith('smartDetect') && type !== 'smartDetectTamper';
}

export function hasObjectLabels(types: readonly string[]): boolean {
  return types.some((type) => type in OBJECT_LABELS);
}

export function objectDetections(events: Iterable<ActiveEvent>): TrackedDetection[] {
  const detections: TrackedDetection[] = [];
  for (const event of objectEvents(events)) {
    for (const type of event.smartDetectTypes) {
      const label = OBJECT_LABELS[type];
      if (label) detections.push(...sightings(event, type).map(({ box, confidence }) => ({ label, confidence, box })));
    }
  }
  return detections;
}

export function plateDetections(events: Iterable<ActiveEvent>): LicensePlateDetection[] {
  // protect reads one plate per event
  return objectEvents(events).flatMap((event) => {
    if (!event.plate) return [];
    const [{ box }] = sightings(event, 'licensePlate');
    return [{ label: 'vehicle', attribute: 'license_plate', plateText: event.plate.text, confidence: confidenceOf(event.plate.confidence), box }];
  });
}

export function faceDetections(events: Iterable<ActiveEvent>): FaceDetection[] {
  return objectEvents(events)
    .filter((event) => event.smartDetectTypes.includes('face'))
    .flatMap((event) => sightings(event, 'face').map(({ box, confidence }) => ({ label: 'person' as const, attribute: 'face' as const, confidence, box })));
}

export function audioDetections(events: Iterable<ActiveEvent>): Detection[] {
  const detections: Detection[] = [];
  for (const event of events) {
    if (event.type !== AUDIO_EVENT_TYPE) continue;
    for (const type of event.smartDetectTypes) {
      detections.push({ label: 'audio', attribute: AUDIO_LABELS[type] ?? type, confidence: 1, box: FULL_FRAME });
    }
  }
  return detections;
}

function objectEvents(events: Iterable<ActiveEvent>): ActiveEvent[] {
  return [...events].filter((event) => isObjectEvent(event.type));
}

function sightings(event: ActiveEvent, type: string): Sighting[] {
  const thumbnails = event.thumbnails.filter((thumbnail) => thumbnail.type === type);
  if (!thumbnails.length) return [{ box: FULL_FRAME, confidence: 1 }];
  return thumbnails.map((thumbnail) => ({ box: boxOf(thumbnail), confidence: confidenceOf(thumbnail.confidence) }));
}

function boxOf({ coord }: ProtectThumbnail): BoundingBox {
  // protect gives x, y, width and height in 0-1000 of the frame
  if (coord?.length !== 4) return FULL_FRAME;
  const [x, y, width, height] = coord.map((value) => clamp(value / 1000, 0, 1));
  return { x, y, width, height };
}

function confidenceOf(confidence: number | undefined): number {
  // protect rates 0-100, an unrated sighting counts as certain
  return confidence && confidence > 0 ? Math.min(confidence, 100) / 100 : 1;
}
