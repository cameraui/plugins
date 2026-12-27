## [1.4.3]

- Minor bugfixes

## [1.4.2]

**Needs camera.ui 2.6.7.**

- **Away from home the Home app picks the picture by what each stream really sends.** camera.ui measures the bitrate of every source and the plugin passes it on, so the iPhone takes the larger picture when the connection carries it. A main stream above what the iPhone takes over mobile data is offered so it takes it anyway, turn off **Allow high bitrate for remote view** if the picture stalls. See [HomeKit](https://docs.cameraui.com/plugins/homekit/#remote-view-on-slow-connections).
- **Secure Video cameras upload their recordings themselves.** Cameras with an HEVC main stream send their recordings to iCloud from the plugin, and the setting **Upload recordings directly** is gone. On iOS 27.3 the Home app offers recording for them again. See [HomeKit](https://docs.cameraui.com/plugins/homekit/#secure-video-on-ios-27).
- **Recordings of Secure Video cameras no longer stop after a few seconds on a slow upload.** Their end is no longer cut off either.
- **Force legacy path is now the setting HomeKit path.** It offers Secure Video or the classic services, and every camera keeps the path it runs on, also when its main stream changes codec. Changing it keeps the pairing. See [HomeKit](https://docs.cameraui.com/plugins/homekit/#camera-settings).
- **Secure Video works with an H.264 main stream.** Set **HomeKit path** to Secure Video and the plugin transcodes the main stream to HEVC. While recording is on in Home, that transcode runs all the time. See [HomeKit](https://docs.cameraui.com/plugins/homekit/#secure-video-on-ios-27).
- **The transcoding settings sit next to HomeKit path, under Video, and show only what the chosen path uses.** **Transcoding** is set for each source and replaces Always transcode and Stream as requested, cameras on the classic services keep what they had set. Its value **Never** replaces **Allow transcoding for mobile data**, and an H.264 sub stream shows at home too. On Secure Video, **Use Hardware Acceleration** covers recordings as well. See [HomeKit](https://docs.cameraui.com/plugins/homekit/#camera-settings).
- **A sub stream in another aspect ratio no longer has to look stretched after Home switches to the main stream.** Set the sub stream's **Transcoding** to **Always**, it then comes in the aspect ratio set under **Interface**. See [HomeKit](https://docs.cameraui.com/plugins/homekit/#remote-view-on-slow-connections).
- **A live view of a camera in privacy mode closes right away with Secure Video.** Recording goes on unless **Privacy mode pauses recording** is on, turning the camera on in the Home app doesn't change that.
- **Changes to a camera reach Home while it runs.** On Secure Video a changed setting, a new sub stream or a new codec of the main stream no longer takes the camera offline in Home. A changed source waits until no view or recording is open. See [HomeKit](https://docs.cameraui.com/plugins/homekit/#camera-settings).
- **A short reconnect no longer ends live views and recordings on Secure Video.** They stay open while camera.ui connects to the camera again.
- **Live views and recordings log the same way for every camera.** Each view ends with one line that shows how long it ran, when its first picture came and, where Home reports it, how many packets got lost on the way. What HAP-NodeJS does for a Secure Video camera goes to its log with **HAP-NodeJS Debug** under **Video**.
- **The QR code shows after Reset Pairing and after a restart of camera.ui.** Before, it stayed empty until the settings were opened again. The same goes for the TVs and the bridge. The setup code shows in the log only while they aren't paired.

## [1.4.1]

**Needs camera.ui 2.6.1.**

- **A camera in Home shows what it uses in camera.ui.** It carries the battery you picked for the camera, and only the lights, sirens and doorbells that are on for it. Both are set in the camera's Plugins tab.
- **Names you give in the Home app stay after a restart.** That covers cameras with their lights, sirens, motion sensor and doorbell, sensors on the bridge and TVs. Renaming the camera, sensor or TV in camera.ui replaces the name from Home.
- **Home no longer reloads cameras after every restart.** Before, it could briefly see a camera without its light and siren, or first set up a camera with a slow stream the wrong way.
- **A security fix for streaming to Apple Home.**

## [1.4.0]

**Needs camera.ui 2.6.0.**

**After the update, check rooms and automations of sensors that share a device.** The main sensor keeps its room and automations. The other sensors of the device move into its accessory and need them set again.

- **Sensors of one device are one accessory in Home.** A door sensor that also reports temperature, say, shows as one accessory named after the device, with the device's battery on it. The accessory details show the device's manufacturer, model and firmware.
- **Sensor readings outside the range Home accepts no longer log a warning.** Home shows the nearest value it accepts.
- **Presence sensors show as occupancy sensors.** They are occupied while the person is home.
- **Outlets show as outlets, and lights get their colors.** An outlet that reports its load shows in Home whether something plugged in draws power. A light that offers color temperature or color can be set to it from Home.
- **Covers and thermostats show in Home.** Blinds, shutters, awnings and curtains show as window coverings, with position, tilt and stop when the device has them. Doors and windows show as doors and windows. A thermostat shows the room temperature, what it is doing and the humidity, switches between the modes it has, and takes a target humidity when the device has one.
- **Fans, valves and scenes show in Home.** A fan turns on and off, with speed, direction and swing when the device has them. Valves show as valves and irrigation zones as sprinklers, with the run time and the time left when the device has them. The zones of one irrigation controller show as one sprinkler, and turning it off stops every zone. A scene shows as a switch that runs the scene and turns itself off again.
- **Humidifiers and dehumidifiers show in Home.** They turn on and off, take a target humidity and show whether they are running. The measured humidity shows when the device reports it.
- **Air purifiers and water heaters show in Home.** An air purifier turns on and off and shows whether it is purifying, with speed, automatic mode, child lock and the filter state when the device has them. A water heater takes a target temperature, turns on and off when it has an off mode and shows the water temperature and whether it is heating.
- **Robot vacuums and lawn mowers show in Home.** Each shows as a switch that is on while the robot cleans or mows. Turning it on starts the robot, turning it off sends it back to its dock, or stops or pauses it where it has none.
- **TVs and projectors show in Home.** Each is a TV of its own with power, inputs, volume and mute, and play and pause from the Control Center remote. Inputs can be hidden and renamed in Home. Pair it with the QR code or PIN under the TV's name in the HomeKit plugin settings. A media player that doesn't say what it is, such as a TV from the Cast integration of Home Assistant, comes in as a TV too. Media players that report themselves as speakers or receivers stay out of Home.
- **A jammed lock shows as jammed in Home.** Before, Home showed its state as unknown.
- **Buttons, access readers, air quality sensors, glass break sensors, chimes and displays show in Home.** A button triggers Home automations, access readers and glass break sensors show as contact sensors, a chime rings from a switch and a display gets a switch per preset.
- **The plugin can upload Secure Video recordings itself.** With **Upload recordings directly** in a camera's HomeKit settings, the recordings go to iCloud from the plugin instead of the home hub. Off by default, and a camera that is already in Home needs pairing again whenever you switch it. See [HomeKit](https://docs.cameraui.com/plugins/homekit/#secure-video-on-ios-27).
- **Carbon monoxide, carbon dioxide, illuminance and vibration sensors reach Home.** The plugin knew them since 1.2.3 but never asked camera.ui for them.
- **A security system offers only the modes it has.** Home leaves out the arm modes the alarm system lacks, and a light dims only within its range.
- **Cameras with a long name can be paired.** Such a camera never showed up in the Home app.
- **Home shows No Response for a device that is offline.** While its plugin is stopped, the device can't be reached or, for a camera's own sensor, the camera is offline, its accessory shows No Response instead of the last state. A command the device turns down shows No Response too, and the state stays as it was.
- **Names in Home keep a leading digit or umlaut.** A sensor named "1st Floor" or "Überdachung" showed up as "st Floor" and "berdachung".
- **Live view in Home has sound with cameras that send less common audio.** Such a camera stayed silent in Home, camera.ui now converts its audio.
- **Privacy mode and disabled cameras.** A camera in privacy mode shows the privacy picture in Home instead of its live picture. Secure Video keeps recording unless **Privacy mode pauses recording** is on, which also shows the camera as turned off in Home. A camera disabled in camera.ui shows as turned off too, ends its open live views right away and records nothing.
- **Smaller fixes.**
  - A camera taken off the plugin right after it was added, or added right after it was taken off, no longer stays behind in Home
  - A bridge that failed to start comes back with the next change to its settings instead of waiting for a restart of the plugin

## [1.3.8]

- Update dependencies

## [1.3.7]

- **Update HAP-NodeJS to 2.3.0.** Security fixes for the connection to Home. Malformed requests or HomeKit Secure Video data no longer crash the plugin.
- Update deps

## [1.3.6]

- Update deps

## [1.3.5]

- **Transcoded live view on the classic path no longer blocks up or freezes.** Cameras that Home cannot play as they are, MJPEG or H.265 on the classic path, got the bitrate the Home app asks for, at best 300 kbit/s for 720p. Now the bitrate follows the picture size and frame rate, and the picture keeps the camera's aspect ratio. A lost packet froze the picture for up to 8 s. Now Home gets a new keyframe as soon as it reports the loss, and every 2 s anyway.
- **Remote live view on the classic path starts on the small stream.** The Home app starts remote view with a small picture and asks for more once the connection holds. Cameras with a source in low or mid resolution now send that one first, transcoded to H.264 in the camera's aspect ratio when needed, and move to the main stream without a break. A slow connection no longer gets the full stream from the start.
- **Remote live view on the Secure Video path keeps the camera's aspect ratio.** When the small stream came from a source with a different shape, a 4:3 substream next to a 16:9 main stream say, the Home app kept that shape after switching to the main stream. The small stream now takes the aspect ratio set in the camera's interface settings.
- **New switches under Advanced, all off by default.** **Always transcode** transcodes live view even when Home could play the camera's stream as it is. **Stream as requested** sends live view in the size, frame rate and bitrate Home asks for. **Always transcode for HKSV** does the same for recordings, as H.264 in the format Home asks for.

## [1.3.4]

- **Battery cameras can sleep.** HomeKit Secure Video only keeps a camera connected for the seconds before an event when hot mode is on for its main stream. Without hot mode, as plugins set it for battery cameras, a recording opens the stream when the event starts.
- **The picture in Home follows the camera's snapshot setting.** It used to fetch a new one on every request, which woke battery cameras. While an event runs or the doorbell rings, it still fetches a fresh one.
- **Pairings move with the plugin.** They are kept in the plugin settings on the main server instead of files on the machine the plugin runs on, so cameras and the bridge stay paired when the plugin moves to a worker or back. Existing pairings are taken over on the first start.
- **Every bridge has its own identity.** Two camera.ui servers in the same network showed up in Home as the same bridge. A bridge that is not paired yet gets an identity of its own on the first start, paired bridges keep theirs.
- **A copy of the server gets new pairings.** After a backup is restored as a copy, the bridge and the cameras get new pairing codes there, so they no longer answer for the original. Add them to Home again on the copy. A move keeps the pairings.
- **The pairing code in the settings works.** A camera or bridge that had no saved code showed a different one on every start, and the code in the settings did not match the one Home expected. Scanning the QR code worked, typing the code did not.
- **HomeKit Secure Video records again after the camera stream got stuck.** The plugin restarts a recording stream that sends nothing for about 25 seconds.
- **Remote live view works over mobile data.** On iOS 27 the Home app stopped the stream right after it started when the iPhone was on 5G or LTE, only Wi-Fi worked. Cameras with a low or mid resolution source also send a small stream from it for slow connections, transcoded only when that source is not HEVC. The new setting **Allow transcoding for mobile data** under **Secure Video**, next to **Force legacy path**, turns the transcoding off.
- **MJPEG cameras work in Home.** Cameras that send neither H.264 nor H.265 were treated as H.265 and only worked on iOS 27. They now get an H.264 stream, transcoded on the server.
- Bump camera.ui engine and SDK

## [1.3.3]

- Bump camera.ui engine and SDK

## [1.3.2]

- **Remote live view stays clean.** Encrypted video packets could end up larger than the size the Home app asked for, so the picture got more and more corrupted when watching away from home.
- The bridge no longer reports "No server addresses are set" when an address is set but missing on this machine. The warning above it names the ignored address and the addresses the plugin does find.

## [1.3.1]

- **A camera that changes its encoder is picked up again.** Switching a camera's main stream from H.264 to H.265 while camera.ui was running left HomeKit recording an H.265 stream labelled as H.264, which Apple dropped after three fragments. The accessory now follows the change.
- **Clean audio in local live view on iOS 27.** HEVC cameras on the Secure Video path could sound distorted when watched at home. Audio now uses the sample rate Apple expects there, remote view was not affected.

## [1.3.0]

- **HomeKit Secure Video for iOS 27.** Cameras with an HEVC main stream use Apple's new secure video services: local and remote live view, recording and two-way audio run on the camera's native HEVC stream without transcoding, so 4K cameras no longer cost a CPU core each. Needs iOS 27 / tvOS 27 on the viewer and the home hub. Remote view is HEVC only on Apple's side, H.264 cameras stay on the classic path.
- **Force legacy path.** A per-camera switch in the advanced settings keeps a camera on the classic HomeKit services, for homes that stay on iOS 26 or older.
- A failed publish no longer drops the camera's pairing. Before, a startup error during publishing removed the accessory including its pairing, so the camera had to be added to Home again.

## [1.2.11]

- Updated camera.ui engine

## [1.2.10]

- Bugfixes and improvements

## [1.2.9]

- Bugfixes and improvements

## [1.2.8]

- When a stream ends, one line reports what the Apple device measured: packet loss, jitter, round trip time and keyframe requests. If no reports arrived, the line says so.
- Minor bugfixes and improvements

## [1.2.7]

- Updated camera.ui engine and deps

## [1.2.5]

- Updated camera.ui engine

## [1.2.4]

- A stale network address no longer kills the bridge. When camera.ui is bound to an address the machine does not have anymore (changed IP, old config), the bridge and camera accessories now skip that address with a warning and publish on the remaining ones, instead of failing to start.

## [1.2.3]

- New sensor types reach HomeKit. Carbon monoxide, carbon dioxide (level plus alarm above 1500 ppm), illuminance and vibration sensors now appear in Apple Home; vibration shows up as a motion sensor since HomeKit has no vibration category. Gas, heat, cold, tamper, problem and power stay camera.ui-only, HomeKit has no matching accessory type.

## [1.2.2]

- Minor bugfixes and improvements

## [1.2.1]

- The bridge is found by the Home app again. It announced itself under a name the network stack couldn't handle, so Home never saw it and pairing by QR code ran into a timeout. The bridge is now called "camera ui Bridge".
- The bridge now starts even when no sensor is exposed yet. QR code, PIN and port are there from the first start, so you can pair the bridge up front and sensors you expose later show up in the Home app right away.

## [1.2.0]

- New camera.ui Bridge accessory for standalone sensors. Contact, occupancy, smoke, leak, temperature, humidity, lock, garage door, switch and security system sensors, plus standalone lights and sirens, come across behind a single bridge. Pair it once and every sensor you expose later joins automatically. QR code, PIN, port and a reset button live in the plugin settings.
- Camera accessories now carry their camera's hardware: spotlight, siren and battery show up on the camera itself, alongside motion and doorbell.
- The "Expose sensor" toggle on the Sensors page decides what reaches HomeKit. Un-exposing a sensor removes it, exposing brings it back.
- Bump camera.ui SDK, requires camera.ui 2.0.23 or newer

## [1.1.7]

- Added new camera settings flag to disable hardware acceleration

## [1.1.6]

- Disabled and offline cameras stay in HomeKit and show a placeholder image instead of disappearing. Snapshots and live streams show "privacy mode" for disabled cameras, "offline" for disconnected ones, and a fallback image when no snapshot is available
- HKSV recording and live streams clean up reliably after retries, reconnects and failed starts. Long-running setups no longer build up CPU and memory when a camera keeps dropping.

## [1.1.5]

- Bugfixes and improvements

## [1.1.4]

- Bugfixes and improvements

## [1.1.3]

- Bump camera.ui engine and SDK

## [1.1.2]

- Bugfixes and improvements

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