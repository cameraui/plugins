## [1.3.1]

- **A security fix in a bundled library.**

## [1.3.0]

**Needs camera.ui 2.6.0.**

- **Ring Alarm, Smart Lighting, chimes and intercoms on the Sensors page.** Each Ring device can be adopted as one device with its sensors and battery: contact, motion, glass break, flood, freeze, smoke and CO sensors, locks, lights, switches, outlets, fans and water valves. The Ring Alarm arms, disarms and sounds its siren, a chime plays its tones and can be snoozed, an intercom rings and opens the door.
- **The location mode as a security system.** Where Ring offers Home, Away and Disarmed without a Ring Alarm, the mode can be adopted on the Sensors page and switched from camera.ui.
- **A switch for the in-home chime.** Doorbells connected to a mechanical or digital chime can turn it off and on.
- **The light switch no longer jumps back for a moment after you switch it.**
- **Doorbells without a wired chime report rings.** Before, only a doorbell connected to a mechanical or digital chime got a doorbell sensor.
- **Charging and low battery stay current.** They only updated when the battery level changed, and the low battery warning stayed on while charging.
- **A light or siren command Ring refuses no longer counts as done.** camera.ui shows the old state again, an automation stops at that step, and the camera's log names the error.
- **The log no longer shows your email and 2FA code when you log in.**
- Fewer requests to Ring while Polling is on

## [1.2.8]

**Needs camera.ui 2.5.0.**

- **Motion and doorbell events arrive again.** Since a recent change to Ring's notifications, the plugin missed motion and rings and logged `Public key is not valid for specified curve`.
- **Ring's Control Center keeps showing camera.ui.** Opening a live view no longer renamed the device to `ring-client-go`.
- **Log Out disconnects from Ring and forgets the login.** It sits below Login in the plugin settings.
- **Motion, doorbell and the live view keep working after a new login.** The same goes for a change of Polling or Location Ids, which needed a restart of the plugin before.
- Update dependencies

## [1.2.7]

- **Battery cameras and doorbells are recognized when you add them.** camera.ui then sets up a battery camera so it can sleep. Needs camera.ui 2.4.0.
- Bump camera.ui engine and SDK

## [1.2.6]

- Bump camera.ui engine and SDK

## [1.2.5]

- Updated camera.ui engine

## [1.2.4]

- Updated camera.ui engine

## [1.2.3]

- Updated camera.ui engine and deps

## [1.2.1]

- Updated camera.ui engine

## [1.2.0]

- Bump camera.ui SDK, requires camera.ui 2.0.23 or newer

## [1.1.3]

- Cleanup

## [1.1.2]

- Bump camera.ui engine and SDK

## [1.1.1]

- Bugfixes and improvements

## [1.1.0]

- Bump camera.ui engine to v2

## [1.0.3]

- Bump camera.ui engine

## [1.0.2]

- Bugfixes and improvements

## [1.0.1]

- Bugfixes and improvements

## [1.0.0]

- Initial Release