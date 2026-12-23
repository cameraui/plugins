import { PluginInterface, PluginRole, SensorType } from '@camera.ui/sdk';

import type { PluginContract } from '@camera.ui/sdk';

export const contract: PluginContract = {
  name: 'Coral',
  role: PluginRole.SensorProvider,
  provides: [SensorType.Object, SensorType.Face, SensorType.Segmenter, SensorType.LicensePlate],
  consumes: [],
  pythonVersion: '3.11',
  interfaces: [
    PluginInterface.ObjectDetection,
    PluginInterface.FaceDetection,
    PluginInterface.Segmentation,
    PluginInterface.LicensePlateDetection,
  ],
};

export default contract;
