# Google Nest

Integrates Google Nest cameras and doorbells into camera.ui through Google Device Access. The plugin signs in to Google, lists your cameras under discovered cameras and gives camera.ui the live stream of each camera you add, along with motion, person, sound and doorbell events. Older Nest cameras that stream over RTSP work as well as the newer ones that only stream over WebRTC.

You set up Device Access once and need four values from Google for it: the ID of a Google Cloud project, the client ID and client secret of an OAuth client in it, and the ID of a Device Access project. If you set up Nest before, for Home Assistant or go2rtc for example, keep those projects and that client and only add what the steps below ask for.

## Setup

1. **Google Cloud project.** Create a project in the [Google Cloud Console](https://console.cloud.google.com/) or pick one you have. Enable the **Smart Device Management API** and the **Cloud Pub/Sub API** in it.
2. **OAuth client.** In the same project, go through three pages under **Google Auth Platform**:
   - **Branding:** app name `camera.ui`, your email as support and developer contact, `https://cameraui.com` as home page, `https://cameraui.com/privacy` as privacy policy and `cameraui.com` as authorized domain. Google needs these to publish the app, they are placeholders. Leave the logo empty, a logo makes Google review the app.
   - **Audience:** user type **External**, then click **Publish app** so it is **In production**. In testing, Google only lets in test users and ends their sign-in after a week.
   - **Clients:** create a client of type **Web application** with `https://www.google.com` as redirect URI, or add that URI to a client you have. Note the client ID and secret.
3. **Device Access project.** In the [Device Access Console](https://console.nest.google.com/device-access), create a project with the client ID from step 2. When it asks about events and a topic, pick **Disable**, the topic follows in step 5. The first visit asks for a one-time fee per Google account. A project you created earlier works as well if it uses this client ID.
4. **Sign in.** In the plugin settings, enter the **Cloud Project ID** from step 1, the **OAuth Client ID** and **OAuth Client Secret** from step 2 and the **Device Access Project ID** from step 3. Then click **Sign in with Google**. Google warns that it hasn't verified the app: it is your own app, continue under **Advanced**. Pick the cameras camera.ui may use and allow access. Google then opens google.com: copy that address and paste it into the dialog in camera.ui. Your cameras now show up under discovered cameras.
5. **Events.** In the Device Access Console, open your project and enable events with the topic the plugin shows under **Pub/Sub Topic**. Then restart the plugin.

Events already on in your Device Access project? A topic that starts with `projects/sdm-prod` no longer gets events from Google: turn events off and on again with the plugin's topic. Any other topic, from Home Assistant for example, can stay. Enter it under **Pub/Sub Topic** in the plugin, both then get events.

Have a refresh token for this client already? Enter it under **Refresh Token** instead of signing in. For events it needs access to Pub/Sub, tokens from Home Assistant have it.

## Notes

- Which events a camera sends depends on the model. Older models also send a picture with each event, camera.ui shows it for the event. For newer models camera.ui takes the picture from the live stream.
- Google holds back events that follow shortly after one of the same kind. They show in the history of the Google Home app, but neither the app nor camera.ui gets them.
- The live stream comes from Google's servers, so a camera only streams while camera.ui can reach Google.
- Two-way audio is not possible. Google's stream for other apps only carries sound from the camera, not to it.

Docs: [Adding a camera](https://docs.cameraui.com/cameras/add-camera) · Guide: [Nest and HomeKit](https://cameraui.com/guides/nest-homekit)
