## [1.2.14]

- **Reconnect saves first.** The button is now "Save and reconnect". Before, it connected with the old values and emptied the form. It also tells you whether the camera answered
- Motion and detection events keep coming after the camera is reconnected or its login is changed

## [1.2.13]

- The debug log no longer lists every event the camera sends

## [1.2.12]

- Person, vehicle and animal detection works on cameras that report them with their motion alarm or as human shape
- A line crossing or a field intrusion reported by the camera no longer ends a motion

## [1.2.11]

**Needs camera.ui 2.6.0.**
- Cameras that camera.ui itself shares over ONVIF no longer show up among the discovered cameras
- Cameras that answer ONVIF only after a login can be added. Before, adding them failed with `HTTP error! status: 400`
- When a camera refuses a request, the log shows the reason the camera gave
- A PTZ move or preset the camera refuses no longer counts as done, an automation stops at that step

## [1.2.10]

- Cameras that report a firmware version of plain digits, such as 1.10, can be added. Before, adding them failed with an error
- Update dependencies

## [1.2.9]

- The URL setting takes `https://` and a path, e.g. `https://192.168.1.100` or `http://192.168.1.100:8899/onvif/device_service`. Before, only the address and port were used, always over http
- When the camera forwards the ONVIF request to another address on the same camera, the plugin follows it. When the connection still fails, the log names the address the plugin tried and where the camera sent it
- Cameras that can only zoom get zoom commands without pan and tilt values

## [1.2.8]

- Bump camera.ui engine and SDK

## [1.2.7]

- Bump camera.ui engine and SDK

## [1.2.6]

- A camera that was unreachable when camera.ui started now comes back on its own
- Updated camera.ui engine

## [1.2.5]

- Updated camera.ui engine

## [1.2.4]

- Updated camera.ui engine and deps

## [1.2.3]

- Driving to a PTZ preset works again. Most cameras name a preset differently from the id they store it under, and the plugin sent the name, so the camera answered that the preset does not exist
- Presets you add or rename in the camera's own app show up within a minute. Previously the list was read once at startup and a new preset needed a plugin restart

## [1.2.1]

- Updated camera.ui engine

## [1.2.0]

- Short motion pulses from thingino cameras no longer slip through. These cameras only report the latest motion state per poll, and the plugin used to spend a request between polls in exactly the moment a one-second motion could start and end, so most triggers collapsed into nothing. Polling now runs back to back during activity
- Tapo cameras no longer flood the log with "other side closed" and drop their event subscription every two minutes. Their firmware kills any event poll it hasn't answered within about 10 seconds; when that happens the plugin now switches to a shorter poll that the camera answers in time
- Bump camera.ui SDK, requires camera.ui 2.0.23 or newer

## [1.1.11]

- Motion events from thingino cameras arrive reliably now. Their firmware (before 02/2026) sends a broken reply when asked which event types it supports, and the plugin gave up on events entirely instead of listening anyway

## [1.1.10]

- Already adopted cameras no longer reappear under Discovered after a while, sometimes twice with the same address. Some cameras report a new identity after a reboot; discovery now recognizes them by their address instead of listing them again

## [1.1.9]

- Less log noise

## [1.1.8]

- Fixed cameras becoming unresponsive after the connection dropped mid-session: a failed event poll ("other side closed", "HTTP error! status: 400") retried without pause, flooding the camera until it stopped answering ONVIF requests entirely, including discovery and PTZ. Failed polls now back off before retrying, and a broken connection no longer discards a still-valid event subscription
- PTZ status polling no longer piles up requests while the camera is unresponsive; it pauses with increasing delays until the camera answers again
- Less log noise: repeated event errors log once instead of flooding the camera log, with a "recovered" line once polling works again, and the capability dump on connect is now a short summary

## [1.1.7]

- Cleanup

## [1.1.6]

- Remove debug logging

## [1.1.5]

- Sensors now show their details in the sensor settings: event sensors list the camera event topics that feed them, the PTZ sensor shows axes, supported move commands and discovered presets
- Bugfixes and improvements
- Bump camera.ui engine and SDK

## [1.1.4]

- Bump camera.ui engine and SDK

## [1.1.3]

- Device URLs entered without a scheme (`192.168.1.100` or `192.168.1.100:8080`) no longer fail with `Invalid URL`; a genuinely broken stored URL now logs the offending value instead of a bare TypeError

## [1.1.2]

- Fixed motion/detection events never arriving on cameras that report an internal or wrong address for their event subscription — event polling now always uses the configured host and port
- Debug logging for incoming ONVIF events (topic, parsed motion state, dropped events) — enable the camera's debug log level to trace event delivery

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