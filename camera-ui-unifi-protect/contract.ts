import { PluginInterface, PluginRole, SensorType } from '@camera.ui/sdk';

import type { PluginContract } from '@camera.ui/sdk';

export const contract: PluginContract = {
  name: 'UniFi Protect',
  role: PluginRole.CameraController,
  provides: [
    SensorType.Motion,
    SensorType.Object,
    SensorType.Audio,
    SensorType.LicensePlate,
    SensorType.Face,
    SensorType.Doorbell,
    SensorType.PTZ,
    SensorType.Contact,
    SensorType.Temperature,
    SensorType.Humidity,
    SensorType.Illuminance,
    SensorType.CarbonDioxide,
    SensorType.Leak,
    SensorType.Tamper,
    SensorType.Smoke,
    SensorType.CarbonMonoxide,
    SensorType.GlassBreak,
    SensorType.Problem,
    SensorType.Heat,
    SensorType.Cold,
    SensorType.Presence,
    SensorType.AirQuality,
    SensorType.Battery,
    SensorType.Button,
    SensorType.Access,
    SensorType.Light,
    SensorType.Switch,
    SensorType.Lock,
    SensorType.Siren,
    SensorType.Chime,
    SensorType.Display,
    SensorType.SecuritySystem,
  ],
  consumes: [],
  interfaces: [PluginInterface.DiscoveryProvider, PluginInterface.SensorDiscovery],
};

export default contract;
