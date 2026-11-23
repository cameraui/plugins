import { PluginInterface, PluginRole, SensorType } from '@camera.ui/sdk';

import type { PluginContract } from '@camera.ui/sdk';

export const contract: PluginContract = {
  name: 'Ring',
  role: PluginRole.CameraController,
  provides: [
    SensorType.Motion,
    SensorType.Battery,
    SensorType.Light,
    SensorType.Siren,
    SensorType.Doorbell,
    SensorType.Switch,
    SensorType.SecuritySystem,
    SensorType.Chime,
    SensorType.Lock,
    SensorType.Contact,
    SensorType.GlassBreak,
    SensorType.Leak,
    SensorType.Cold,
    SensorType.Smoke,
    SensorType.CarbonMonoxide,
    SensorType.Temperature,
    SensorType.Tamper,
    SensorType.Outlet,
    SensorType.Fan,
    SensorType.Valve,
  ],
  consumes: [],
  interfaces: [PluginInterface.DiscoveryProvider, PluginInterface.SensorDiscovery],
};

export default contract;
