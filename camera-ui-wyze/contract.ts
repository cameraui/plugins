import { PluginInterface, PluginRole, SensorType } from '@camera.ui/sdk';

import type { PluginContract } from '@camera.ui/sdk';

export const contract: PluginContract = {
  name: 'Wyze',
  role: PluginRole.CameraController,
  provides: [SensorType.Motion, SensorType.Object, SensorType.Doorbell, SensorType.Switch, SensorType.Siren, SensorType.Light, SensorType.Garage],
  consumes: [],
  interfaces: [PluginInterface.DiscoveryProvider],
};

export default contract;
