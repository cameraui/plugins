# UniFi Protect

Integrates the cameras and doorbells of a UniFi Protect console into camera.ui. Handles discovery, live streams, snapshots, and motion, smart detection, audio and doorbell events. Cameras with a speaker get two-way audio, PTZ cameras can be moved and sent to their presets. A doorbell with a fingerprint or NFC reader reports access attempts, one with a screen shows a message or preset you pick, one wired to a door lock opens it. The package camera of a doorbell can be added as a camera of its own, with its flashlight as a light. Where a camera has them, it gets switches for its status light, night vision and the chime it rings, and a light level reading.

Protect accessories show up on the Sensors page under Discovered: contact, motion, temperature, heat and cold, humidity, light level, leak, smoke, CO, glass break and tamper readings of UP-Sense and SuperLink sensors, faults of a SuperLink smoke detector, the buttons of key fobs, keypads, SuperLink buttons and sensors, air quality sensors, floodlights, relays, sirens, chimes, speakers and the inputs of an alarm hub, its emergency button included. Status lights of sensors, floodlights and relays become switches. Key fobs report whether they are at home, so do users whose UniFi Protect app shares their location. The Alarm Manager becomes a security system, its settings pick the arm profile for away, home and night, and the console reports its CPU temperature.

Two-way audio goes through the console. With "Two-way audio directly to the cameras" turned on, your voice goes straight to the camera without being converted, which needs camera.ui to reach the cameras themselves, not only the console.

Sign in with a local user of the console. The plugin turns on RTSP for the cameras you add, which needs a user with full management rights for Protect. Switches, lights, relays, sirens, chimes and speakers, doorbell messages, the door lock and the alarm need the same rights.

Docs: [Adding a camera](https://docs.cameraui.com/cameras/add-camera) · Guide: [UniFi Protect and HomeKit](https://cameraui.com/guides/unifi-protect-homekit)
