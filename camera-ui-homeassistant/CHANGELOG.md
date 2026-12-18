## [1.2.2]

**Needs camera.ui 2.6.7.**

- **New cameras from Home Assistant start with Keep streams ready on.** That goes for wired cameras that stream locally, battery and cloud cameras keep it off. The live view opens faster, and HomeKit Secure Video clips begin with the seconds before the motion. Cameras you added before keep their setting.

## [1.2.1]

**Needs camera.ui 2.6.1.**

- **Adopted entities start with what they offer.** After a restart a TV has its inputs, volume and power right away and a light its brightness and colors, even while Home Assistant is still connecting. The same goes for the light and siren of a camera from Home Assistant. Before, Home briefly saw them without and reloaded them.
- **A TV keeps its inputs while it is off.** Home Assistant lists no inputs for a TV that is off, so they disappeared from Apple Home until the TV was on again.

## [1.2.0]

**Needs camera.ui 2.6.0.**

- **Entities of a device stay together.** Sensors from one Home Assistant device form one device in camera.ui, with the name, manufacturer and model from Home Assistant. The device's battery comes along as one battery sensor. Sensors you adopted before join their device on the first start after the update.
- **Buttons and air quality.** Event entities with the device class Button come in as buttons with single, double and long presses. The air quality readings of a device (AQI, PM2.5, PM10, VOC and NO₂) come in as one air quality sensor.
- **Alarm panels keep their modes.** An alarm panel offers in camera.ui, HomeKit and automations only the arm modes it has in Home Assistant.
- **People come in as presence.** A person from Home Assistant shows whether they are home, and the zone while they are away.
- **Lights bring their brightness and colors, outlets come in as outlets.** A light can be dimmed and set to the white tones and colors it has in Home Assistant. A switch with the device class Outlet comes in as an outlet when you adopt it, switches adopted before stay switches.
- **Covers and thermostats come in.** Blinds, shutters, awnings, curtains, doors and windows open and close from camera.ui, and stop, move to a position or tilt when Home Assistant offers it. Climate entities come in as thermostats with their modes, target temperature or range, target humidity, presets and fan modes.
- **Fans, valves, scenes and scripts come in.** A fan keeps its speeds, direction, oscillation and presets. Water and gas valves open and close, and move to a position when Home Assistant offers it. Scenes and scripts come in as scenes, running one in camera.ui runs it in Home Assistant.
- **Humidifiers come in.** Humidifiers and dehumidifiers turn on and off from camera.ui and keep their target humidity and modes. They show the humidity they measure and whether they are working, when Home Assistant reports it.
- **Air purifiers and water heaters come in.** A fan whose device reports its filter comes in as an air purifier, with its speed, presets, auto mode, filter and child lock. Purifiers you adopted as fans before stay fans. Water heaters keep their modes, target temperature and away mode, and turn on and off where Home Assistant offers it. A mode camera.ui has no name for shows as On.
- **Robot vacuums and lawn mowers come in.** They show what they are doing and take the commands they have in Home Assistant: a vacuum starts, pauses, stops, returns to its dock, beeps to be found and cleans a spot, a mower starts, pauses and returns to its dock. A vacuum keeps its fan speeds.
- **TVs, speakers and other media players come in.** They show whether they are on and what they play, and take the commands they have in Home Assistant: play, pause, stop, next and previous. Power, volume, mute and the input source work when Home Assistant offers them.
- **Locks show when they are jammed, locking or unlocking.** Before, a jammed lock showed an unknown state, and a lock on its way showed as already there.
- **A command Home Assistant refuses no longer counts as done.** camera.ui shows the old state again, and an automation stops at that step.
- **Temperatures from a Home Assistant set to Fahrenheit are right.** 72 °F showed as 72 °C.

## [1.1.1]

**Needs camera.ui 2.5.0.**

- **Notify targets are for admins.** The Home Assistant notify targets belong to the whole installation: only admins see them under Devices in the notification settings and switch them on or off, and they follow the admins' notification settings.
- Update dependencies

## [1.1.0]

**Needs camera.ui 2.4.8.**

- **Cameras from Home Assistant.** Cameras that other integrations add to Home Assistant can be adopted on the Cameras page. They stream through Home Assistant, and their motion, person, vehicle, animal, sound, doorbell and battery sensors, light and siren come along with the camera.
- **Sensors of a camera come in as what they detect.** Adopted on their own on the Sensors page, a camera's person, vehicle and animal sensors become object detection instead of motion, its sound sensors audio with the sound's name. Sensors you adopted before keep their type.
- **Two-way audio through Home Assistant.** Works with Home Assistant 2026.11 or newer, the README says what it needs.

## [1.0.19]

**Needs camera.ui 2.4.4.**

- **Sound sensors come in as audio sensors.** Binary sensors with the device class Sound can be adopted and report a sound while they are on.
- **Binary sensors can be doorbells.** List them under **Doorbell Entities** in the plugin settings, the doorbell rings when the sensor turns on. Thanks @JxnLexn!
- **Excluded Entities is gone.** Entities you don't want can be hidden on the Sensors page instead. Entities you had excluded show up as discovered again once.

## [1.0.18]

- Bump camera.ui engine and SDK

## [1.0.17]

- Bump camera.ui engine and SDK

## [1.0.16]

- **Home Assistant entities show up for adoption again.** One device whose integration uses numbers in its identifiers, or an entity named with a plain number, made the whole search fail.

## [1.0.15]

- Updated camera.ui engine

## [1.0.14]

- Updated camera.ui engine

## [1.0.13]

- **Tapping a notification opens the event.** The Home Assistant app jumps to the camera.ui panel, straight to the camera's timeline at the moment of the detection. Needs the Home Assistant integration with the sidebar panel; without it the tap keeps opening just the app.

## [1.0.12]

**Needs camera.ui 2.1.13.**

- **Adopted entities stay adopted, across restarts of the plugin and of camera.ui.** camera.ui keeps the list now, the plugin cannot lose it anymore.
- **Renaming an entity in Home Assistant keeps the sensor**, with its camera assignments, automations and history.
- **Entities you delete in Home Assistant are marked as removed in camera.ui.** They stay, with everything assigned to them, until you delete them on the sensors page too.
- **Notification pictures show up on the phone.** Without remote access the picture URL only worked inside the LAN, so Home Assistant notifications usually arrived without an image. Pictures now load through Home Assistant itself. Needs the Home Assistant integration 0.4.0.
- **One push per phone.** The plugin offered Home Assistant's catch-all notify service, the phone's own service and the phone's notify entity as three separate targets, so a notification arrived up to three times. Only real device targets are listed now. Follow-up pushes of the same event replace the notification instead of stacking, and silent updates stay silent.
- Once after this update: entities adopted with 1.0.11 show up as discovered again and their old entries are marked as removed. Delete the old entries and adopt the entities once more.

## [1.0.11]

- Entities are imported by choice now. Instead of importing every entity it can map, the plugin lists them in the Discovered section of the sensors page, with name, type and room; you pick what comes over, and removing a sensor there stops its import for good. This also applies to entities imported by earlier versions: after the update they all show up as discovered again, so pick the ones you actually use; their old entries clean themselves up, so a re-added entity starts fresh, without earlier camera assignments. Needs camera.ui 2.1.11.

## [1.0.10]

- Updated camera.ui engine and deps

## [1.0.8]

- The "entities imported" sync log only appears at startup and when entities were actually added or removed, instead of repeating every few minutes.
- Updated camera.ui engine

## [1.0.7]

- **Fixed the connection inside the Home Assistant add-on.** The add-on was missing the Home Assistant API permission, so the automatic connection was always rejected with "rejected the access token". Update the camera.ui add-on to 0.1.7 and the connection works without any configuration again.
- **A manually entered URL and token now win over the add-on connection.** Before, the automatic add-on path always took priority, so entering your own credentials had no effect.
- Fix camera.ui engine

## [1.0.6]

- **Notify entities work as delivery targets.** Entity-based notify services now show up under Settings > Notifications and are called through notify.send_message. The bare send_message service no longer appears as a target, sending to it always failed with a 400 error. These targets carry title and text only, Home Assistant does not accept a picture there.

## [1.0.5]

**Requires camera.ui 2.1.3. If you use the camera.ui integration in Home Assistant, update it as well.**

- **Imported sensors no longer flood Home Assistant with camera.ui devices.** Imports now start unexported and are marked with their origin, so the camera.ui integration and the MQTT bridge never send them back to Home Assistant, even if you export them for other bridges like HomeKit. Existing imports are marked on the next plugin start; reload the camera.ui integration in Home Assistant once to drop the stray devices.

## [1.0.4]

- **Fixed an import loop with the camera.ui MQTT bridge.** Sensors camera.ui exported to Home Assistant could be imported right back, creating endless duplicates. New entities are now only picked up by a guarded sync that knows camera.ui's own exports, never straight from the live stream, and when that check cannot run, imports pause instead of running unguarded.

## [1.0.3]

- Bugfixes

## [1.0.2]

- **Home Assistant notify services deliver camera.ui notifications.** Under Settings > Notifications the plugin now offers every notify service Home Assistant knows (companion app, TTS, Telegram, ...) as a target. Pick a service, and camera.ui alerts arrive on that channel with title, text and picture.

## [1.0.1]

- Minor fixes and improvements

## [1.0.0]

- Initial release
