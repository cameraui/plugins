import { PluginInterface, PluginRole, SensorType } from '@camera.ui/sdk';

import type { PluginContract } from '@camera.ui/sdk';

export const contract: PluginContract = {
  name: 'Home Assistant',
  role: PluginRole.CameraAndSensorProvider,
  provides: [
    SensorType.Motion,
    SensorType.Object,
    SensorType.Audio,
    SensorType.Battery,
    SensorType.Occupancy,
    SensorType.Contact,
    SensorType.Doorbell,
    SensorType.Button,
    SensorType.Smoke,
    SensorType.Leak,
    SensorType.Gas,
    SensorType.CarbonMonoxide,
    SensorType.Heat,
    SensorType.Cold,
    SensorType.Vibration,
    SensorType.Tamper,
    SensorType.Problem,
    SensorType.Power,
    SensorType.Temperature,
    SensorType.Humidity,
    SensorType.Illuminance,
    SensorType.CarbonDioxide,
    SensorType.AirQuality,
    SensorType.Presence,
    SensorType.Lock,
    SensorType.Garage,
    SensorType.Cover,
    SensorType.Thermostat,
    SensorType.SecuritySystem,
    SensorType.Switch,
    SensorType.Outlet,
    SensorType.Light,
    SensorType.Siren,
  ],
  consumes: [],
  interfaces: [PluginInterface.Notifier, PluginInterface.SensorDiscovery, PluginInterface.DiscoveryProvider],
};

export default contract;
