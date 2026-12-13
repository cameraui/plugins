# Wyze

Integrates Wyze cameras into camera.ui, with device discovery, live streaming, motion and doorbell events, and the switches, siren and light of a camera.

## Setup

1. Create an API key in the [Wyze developer console](https://developer-api-console.wyze.com/). Wyze explains the steps in [Creating an API Key](https://support.wyze.com/hc/en-us/articles/16129834216731).
2. In the plugin settings, enter the email and password of your Wyze account, the key's ID as API ID and the key itself as API Key, then press Login.

Two-step verification has to be off for the account, the plugin can't enter a code. The cameras are then offered under Discovered on the Cameras page. Log Out disconnects and forgets the login.

## Cameras

Live view runs directly between camera.ui and the camera in your network, each camera gets an HD and an SD stream. Motion and doorbell events come from your Wyze account, a few seconds after Wyze saw them. With Cam Plus they also say whether it was a person, a vehicle or a pet.

Where the model has them, a camera gets switches for its power and its motion detection, its siren, its light (floodlight, spotlight, lamp socket or the light of the Bulb Cam) and the garage door controller.

- The camera needs a firmware with DTLS. Update it in the Wyze app before adding it.
- Cameras on Wyze's Gwell platform don't stream yet: Wyze Cam Pan v4, Wyze Cam OG, OG Telephoto and OG (2025).

Docs: [Adding a camera](https://docs.cameraui.com/cameras/add-camera) · Guide: [Wyze and HomeKit](https://cameraui.com/guides/wyze-homekit)
