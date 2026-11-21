import {
  AirQualityCapability,
  AirQualityInfo,
  AirQualityProperty,
  AudioSensor,
  BatteryCapability,
  BatteryInfo,
  ChargingState,
  MotionSensor,
  ObjectSensor,
} from '@camera.ui/sdk';

import { importOptions } from './types.js';

import type { AirQualityReading, ObjectDetectionLabel } from '@camera.ui/sdk';

// event entities only say that something happened, hold it like a camera plugin holds a push
const PULSE_MS = 10_000;
const FULL_FRAME = { x: 0, y: 0, width: 1, height: 1 };
const AIR_QUALITY_CAPABILITIES: Record<AirQualityReading, AirQualityCapability> = {
  [AirQualityProperty.Aqi]: AirQualityCapability.Aqi,
  [AirQualityProperty.Pm25]: AirQualityCapability.Pm25,
  [AirQualityProperty.Pm10]: AirQualityCapability.Pm10,
  [AirQualityProperty.Voc]: AirQualityCapability.Voc,
  [AirQualityProperty.No2]: AirQualityCapability.No2,
};
// to μg/m³, no2 at 20 °C and 1 atm the way home assistant converts it
const MICROGRAMS_PER_UNIT: Partial<Record<AirQualityReading, Record<string, number>>> = {
  [AirQualityProperty.Voc]: { 'μg/m³': 1, 'mg/m³': 1000 },
  [AirQualityProperty.No2]: { 'μg/m³': 1, ppb: 1.9125, ppm: 1912.5 },
};

export interface CameraDetector<T> {
  set(key: string, value: T, on: boolean): void;
  pulse(key: string, value: T): void;
}

class ActiveSet<T> {
  private readonly entries = new Map<string, { value: T; timer?: NodeJS.Timeout }>();

  constructor(private readonly changed: () => void) {}

  get values(): Set<T> {
    return new Set([...this.entries.values()].map((entry) => entry.value));
  }

  public set(key: string, value: T, on: boolean): void {
    clearTimeout(this.entries.get(key)?.timer);
    if (on) this.entries.set(key, { value });
    else this.entries.delete(key);
    this.changed();
  }

  public pulse(key: string, value: T): void {
    clearTimeout(this.entries.get(key)?.timer);
    const timer = setTimeout(() => {
      this.entries.delete(key);
      this.changed();
    }, PULSE_MS);
    this.entries.set(key, { value, timer });
    this.changed();
  }

  public clear(): void {
    for (const entry of this.entries.values()) clearTimeout(entry.timer);
    this.entries.clear();
  }
}

export class HaMotionSensor extends MotionSensor implements CameraDetector<true> {
  private readonly active = new ActiveSet<true>(() => this.reportDetections(this.active.values.size > 0));

  constructor(nativeId: string) {
    super('Home Assistant Motion', importOptions(nativeId));
  }

  public set(key: string, value: true, on: boolean): void {
    this.active.set(key, value, on);
  }

  public pulse(key: string, value: true): void {
    this.active.pulse(key, value);
  }

  protected override onStop(): void {
    this.active.clear();
  }
}

export class HaObjectSensor extends ObjectSensor implements CameraDetector<ObjectDetectionLabel> {
  private readonly active = new ActiveSet<ObjectDetectionLabel>(() => this.report());

  constructor(nativeId: string, name = 'Home Assistant Object') {
    super(name, importOptions(nativeId));
  }

  public set(key: string, label: ObjectDetectionLabel, on: boolean): void {
    this.active.set(key, label, on);
  }

  public pulse(key: string, label: ObjectDetectionLabel): void {
    this.active.pulse(key, label);
  }

  protected override onStop(): void {
    this.active.clear();
  }

  private report(): void {
    const labels = this.active.values;
    if (labels.size === 0) {
      this.reportDetections(false);
      return;
    }
    this.reportDetections(
      true,
      [...labels].map((label) => ({ label, confidence: 1, box: FULL_FRAME })),
    );
  }
}

export class HaAudioSensor extends AudioSensor implements CameraDetector<string> {
  private readonly active = new ActiveSet<string>(() => this.report());

  constructor(nativeId: string, name = 'Home Assistant Audio') {
    super(name, importOptions(nativeId));
  }

  public set(key: string, sound: string, on: boolean): void {
    this.active.set(key, sound, on);
  }

  public pulse(key: string, sound: string): void {
    this.active.pulse(key, sound);
  }

  protected override onStop(): void {
    this.active.clear();
  }

  private report(): void {
    const sounds = this.active.values;
    if (sounds.size === 0) {
      this.reportDetections(false);
      return;
    }
    this.reportDetections(
      true,
      [...sounds].map((sound) => ({ label: 'audio', confidence: 1, box: FULL_FRAME, attribute: sound || undefined })),
    );
  }
}

export type BatteryPart = 'level' | 'low' | 'charging';

export class HaBatteryInfo extends BatteryInfo {
  constructor(nativeId: string, parts: ReadonlySet<BatteryPart>, name = 'Home Assistant Battery') {
    super(name, importOptions(nativeId));
    this.follow(parts);
  }

  public follow(parts: ReadonlySet<BatteryPart>): void {
    const capabilities: BatteryCapability[] = [];
    if (parts.has('low')) capabilities.push(BatteryCapability.LowBattery);
    if (parts.has('charging')) capabilities.push(BatteryCapability.Charging);
    if (capabilities.join() !== this.capabilities.join()) this.capabilities = capabilities;
  }

  public apply(part: BatteryPart, state: string): void {
    if (part === 'level') {
      const level = Number(state);
      if (Number.isNaN(level)) return;
      this.setLevel(level);
      return;
    }
    if (part === 'low') {
      this.setLow(state === 'on');
      return;
    }
    this.setCharging(state === 'on' ? ChargingState.Charging : ChargingState.NotCharging);
  }
}

export class HaAirQualityInfo extends AirQualityInfo {
  constructor(nativeId: string, name = 'Home Assistant Air Quality') {
    super(name, importOptions(nativeId));
  }

  public follow(parts: ReadonlySet<AirQualityReading>): void {
    const capabilities = [...parts].map((part) => AIR_QUALITY_CAPABILITIES[part]).sort();
    if (capabilities.join() !== [...this.capabilities].sort().join()) this.capabilities = capabilities;
  }

  public apply(part: AirQualityReading, state: string, unit: string | undefined): void {
    const factors = MICROGRAMS_PER_UNIT[part];
    // the micro sign and the greek mu look alike, integrations use both
    const factor = factors ? factors[unit?.replace('µ', 'μ') ?? ''] : 1;
    const value = Number(state);
    if (factor === undefined || Number.isNaN(value)) return;
    this.setReading(part, value * factor);
  }
}
