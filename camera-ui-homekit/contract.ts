import { PluginRole } from '@camera.ui/sdk';

import { HOMEKIT_SENSOR_TYPES } from './src/bridge/sensorTypes.js';

import type { PluginContract } from '@camera.ui/sdk';

export const contract: PluginContract = {
  name: 'HomeKit',
  role: PluginRole.Hub,
  provides: [],
  consumes: HOMEKIT_SENSOR_TYPES,
  interfaces: [],
};

export default contract;
