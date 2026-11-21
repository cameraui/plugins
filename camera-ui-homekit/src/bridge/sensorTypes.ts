import { SensorType } from '@camera.ui/sdk';

export const NOT_EXPORTED_TYPES = [
  SensorType.Object,
  SensorType.Audio,
  SensorType.Face,
  SensorType.FaceEmbedder,
  SensorType.PersonEmbedder,
  SensorType.Segmenter,
  SensorType.LicensePlate,
  SensorType.Classifier,
  SensorType.Clip,
  SensorType.ObjectAssist,
  SensorType.Gas,
  SensorType.Heat,
  SensorType.Cold,
  SensorType.Tamper,
  SensorType.Problem,
  SensorType.Power,
  SensorType.PTZ,
] as const;

export type HomeKitSensorType = Exclude<SensorType, (typeof NOT_EXPORTED_TYPES)[number]>;

export const HOMEKIT_SENSOR_TYPES = Object.values(SensorType).filter((type): type is HomeKitSensorType => !(NOT_EXPORTED_TYPES as readonly SensorType[]).includes(type));
