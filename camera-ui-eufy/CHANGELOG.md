## [2.2.9]

- **Some battery cameras without a HomeBase no longer drain their battery while nobody watches.** Each time they went to sleep, they were woken again right away.
- **Live audio plays on more cameras, such as the SoloCam S340 and E30.** Part of their sound arrived in a form the plugin could not play.

## [2.2.8]

- **Locking and unlocking works on the Smart Lock C110 and the Smart Lock T8503.** Before, the command failed with an error.
- **Locking and unlocking moves the bolt on every Smart Lock Touch & Wi-Fi.** Some reported the command as done while the bolt stayed where it was.
- **Start, pause and return to dock work on the RoboVac S1 Pro.** Before, each of them failed with an error.

## [2.2.7]

- **A HomeBase or an NVR S4 Max without a battery no longer shows a battery level.** Some showed a low battery before.

## [2.2.6]

- **Choosing a pan and tilt preset moves the camera to it.** Before, the camera stayed where it was and the preset was saved again at that position. Presets changed this way have to be set again in the Eufy app.
- **The preset list shows only the presets that are saved.** Empty slots no longer show up as presets.
- **The Smart Lock E30, E31, C34 and FamiLock E35 no longer show up as cameras.**

## [2.2.5]

- **Guard mode can be changed again on a HomeBase 3.** Since version 2.2.3 some HomeBase 3 kept their old mode.
- **The RTSP stream mode starts again on cameras shared with the account camera.ui uses.** The cameras refused it since version 2.2.3.
- **Live view no longer fails after camera.ui has run for a few days.** This hit the eufyCam S4 (T8172), among others, and only a restart helped.
- **Pan and tilt work on the Floodlight Cam S330 (T8423).** The camera refused to move before.
- **More cameras that run without a HomeBase get a guard mode control.** Before, only a few models had one.
- **Locks that connect without a HomeBase or bridge show the right battery level.** Some showed a wrong charge before.
- **The Flood and Freeze Sensor E20, Glass Break Sensor E10, Key Fob E10 and Panic Button E10 no longer show up as cameras.**
- **The model of a Eufy device shows its model code, such as T8410, instead of a product name.**

## [2.2.4]

- **Live view works again on the Pet Camera D605 (T7200), the 4G Starlight Cam (T8152, T8153) and the T7203, T8360 and T8440.** It failed since version 2.2.3.
- **The Indoor Cam S350 (T8416) and the MiniBase Chime (T8023) show their model name.** camera.ui showed only the model code before.

## [2.2.3]

**Needs camera.ui 2.6.7.**

- **Talking through a camera behind a HomeBase 3 can be heard again.** The camera played nothing since version 2.1.2.
- **Talking through an Indoor Cam T8410C or a Video Doorbell S4 sends the audio format these cameras expect.** They got audio they could not play before and stayed silent.
- **Talking through a Video Doorbell T8200 or T8201 works.** camera.ui offered no two-way audio for them before.
- **Talking through a camera no longer cuts out for a moment when the voice gets loud.**
- **The sound of some cameras no longer runs about a second ahead of the picture.**
- **The Video Smart Lock S330 rings as a doorbell.** Its doorbell button did nothing in camera.ui before.
- **The S1 camera (T8L60) shows as a camera.** It showed up as a light before.
- **The Wi-Fi Doorbell Chime 2 (T8026) no longer shows up as a camera.**
- **The light switches on more cameras.** This includes the Floodlight Cam E30 (T8426), T8422 and T8424, the SoloCam S340 (T8170) and E42 (T8173), the eufyCam C35 (T8110) and a T8420 without a HomeBase. camera.ui showed no light control for them, or the light did not react.
- **Turning a camera on or off no longer fails with an error.** The camera switched anyway, and other commands to the same station waited half a minute behind it.
- **eufyCam S3 Pro and S4 behind a HomeBase show their battery.** camera.ui treated them as wired cameras before.
- **Wired cameras such as the Indoor Cam T8400 and the eufyCam E330 Professional no longer show a battery.** camera.ui treated them as battery cameras before.
- **A Video Doorbell E340 on a doorbell wire counts as a wired camera.** Its live view no longer stops after the Max Live Stream Duration, and camera.ui takes fresh snapshots from it.
- **Locks such as the Smart Lock C220 show a lock or unlock from the Eufy app or at the door right away.** The new state showed only after a restart before, and an automatic relock not at all. Lock commands a C220 ignored at times now get through.
- **Locks that connect through a HomeBase or a bridge show whether they are locked.** camera.ui showed no state for some of them before.
- **Robot vacuums of the older Tuya line, such as the X8 Pro and the G series, can be adopted.** camera.ui starts, pauses and docks them and shows when they are paused or have a fault.
- **An Omni S2 Pro or Omni E35 shows its state right after camera.ui starts.** It showed nothing until the robot reported again.
- **An entry sensor no longer shows a low battery the Eufy app does not show.**
- **The siren of a MiniBase Chime comes to camera.ui.**
- **Stream Mode explains P2P and RTSP below the field.**

## [2.2.2]

- **Robot vacuums, freeze sensors and tamper sensors can be adopted.** Adopting them failed with `not declared in contract.provides`.

## [2.2.1]

**Needs camera.ui 2.6.1.**

- **Adopted lights, batteries and robot vacuums keep what they offer after a restart.** Until the Eufy account was connected again, a light came without its brightness, a battery without its charging state and a vacuum without its suction levels, and Home reloaded them.

## [2.2.0]

**Needs camera.ui 2.6.0.**

- **Sensors of a Eufy device stay together.** A device with several sensors, a HomeBase with guard mode and siren for example, shows as one device in camera.ui, named like in the Eufy app, an entry or motion sensor with its battery. Sensors you adopted before join their device on the first start after the update.
- **Eufy robot vacuums can be adopted on the Sensors page**, newer models such as the Clean X10 Pro Omni. camera.ui starts, pauses and docks them, lets them beep to be found and sets the suction level.
- **Eufy smart lights can be adopted on the Sensors page**, such as the Permanent Outdoor Lights E22, and switched and dimmed there.
- **The freeze alarm of the Water and Freeze Sensor comes to camera.ui**, as a sensor of its own next to the leak.
- **An entry sensor shows when it is taken off its mount**, as a tamper sensor next to the contact.
- **A command the Eufy device refuses no longer counts as done.** camera.ui shows the old state again, and an automation stops at that step.
- **The live view of a Floodlight Cam T8420 keeps running.** It stopped after about a minute before.
- **The Smart Lock Touch (T8510) with a Wi-Fi Bridge locks and unlocks.** It did not react to any command from camera.ui before.
- **A camera behind a HomeBase 3 switches from RTSP to P2P right away.** It waited half a minute and logged that the RTSP stream could not be withdrawn.
- **The guard mode of a Solo OutdoorCam C22 (T8442) can be switched.** The camera kept its old mode before.
- **The Indoor Cam S350 behind a HomeBase 3 no longer shows a battery.** It showed a battery at 100 % that never changed, and its snapshot was renewed less often than on other wired cameras.
- **Every eufyCam S3 Pro behind a HomeBase can be turned on and off.** Some of them showed no switch in camera.ui.
- **The Floodlight Cam T8420 behind a HomeBase can be turned on and off.** camera.ui showed no switch for it before.
- **The live view starts without a picture less often.** On some cameras it now and then stayed without a picture until the plugin connected again.

## [2.1.7]

- **The Smart Lock C30 locks and unlocks.** It did not react to any command from camera.ui before.
- **Eufy notifications come back by themselves when their connection stalls.** Detections and doorbell presses could stay away until the plugin restarted.

## [2.1.6]

- **The spotlight of a Video Doorbell E340 or C45 behind a HomeBase can be switched.** camera.ui showed no light control for it before.
- **The Smart Lock C33 locks and unlocks.** It did not react to any command from camera.ui before.
- **The plugin no longer crashes now and then while it connects to a device.** The live views and controls of every Eufy device dropped with it.

## [2.1.5]

- **A HomeBase S1 Pro or a recorder connects on accounts where it failed with error 401**, for example in the UK and Switzerland. The live view and controls of the cameras behind it work there now.
- **The Video Doorbell C30 and C31 ring in camera.ui.** Their button press never reached camera.ui before.
- **The Wired Doorbell 2K shows a live view on more firmware versions.** On some it stayed without a picture.
- **The Smart Lock C220 locks and unlocks without a HomeBase.** Every command failed after about a minute.
- **The Floodlight Cam T8420 shows a live view.** It accepted the live view and never sent a picture.
- **The Eufy Water and Freeze Sensor can be adopted on the Sensors page** and reports leaks. It never showed up there before.
- **The Smoke Alarm E10 can be adopted on the Sensors page** and reports smoke. It never showed up there before.
- **A doorbell press or detection comes in once.** On some accounts every ring and detection reached camera.ui twice.
- **A HomeBase S1 Pro no longer fills the log with "P2P connect timeout" warnings.** The plugin kept trying a connection this HomeBase does not offer.
- **Log Out also forgets the password.** Before, the plugin logged in again on its own after a restart.
- Update dependencies

## [2.1.4]

- **The guard mode of an Indoor Cam P24 (T8410) can be changed.** The camera kept its old mode, in the Eufy app too.
- **A HomeBase that could not be reached at startup, or whose connection dropped, connects again by itself.** Until now it stayed without a connection until the next command, such as a guard mode change.

## [2.1.3]

- **Video Smart Lock S330: add it again as a camera.** It now shows up under the cameras, with its live view and the lock as a control. The lock sensor adopted so far shows as removed, delete it on the Sensors page.
- **Cameras behind a HomeBase S1 Pro show the picture of their latest event**, read from the HomeBase. In Home mode the HomeBase sends no notifications, their recordings now come in as motion, up to half a minute late.
- **The second lens of a PoE S4 is a camera of its own.** It is offered once the S4 is added, and pan and tilt move to it, since they turn that lens.
- **Cameras behind a recorder that send G.711 audio play with sound.** They played without sound before.
- **A HomeBase S1 Pro can be armed and disarmed again after its connection dropped.** It refused every new connection for up to an hour, also from the Eufy app.
- **Controls a camera reports after startup show up right away**, such as a light, siren or pan and tilt. They appeared only after the next restart before.
- Update dependencies

## [2.1.2]

- **Cameras behind a HomeBase 3 no longer lose their live view for hours.** With two or more cameras streaming, one of them could stay without a picture until the HomeBase restarted.
- **Baby monitors from eufy Care connect**, such as the T8360. Their connection failed with error 20028.
- **Smaller fixes.**
  - A camera whose connection setup failed once streams again without a plugin restart
  - The picture of the latest event comes back after a new login
  - A full disk no longer stops the plugin when a notification comes in
- Update dependencies

## [2.1.1]

- **Some cameras without a HomeBase show a live view again**, among them the Wired Doorbell 2K and the Floodlight Cam 2. They accepted the live view and never sent a picture.
- **Some HomeBases and cameras connect reliably after a restart again.** Their connection failed on most restarts.
- **Cameras connect when no direct connection gets through**, for example with camera.ui in Docker on the default bridge network. The plugin then goes through Eufy's relay servers, like the Eufy app.
- **A live view that joins a running stream starts at its next full frame** instead of a broken picture.
- **More cameras behind a recorder (T8N00) show a live view with sound**: the PoE Cam E41, eufyCam S3 Pro, Indoor Cam Pan & Tilt and Video Doorbell E340, on a 64-bit system. The PoE Cam E41 no longer shows a battery it does not have.
- **The Video Doorbell C30 shows a live view**, without sound and on a 64-bit system.
- **More devices work as in the Eufy app.** The spotlight of a Wall Light Cam S4 can be switched, an older Smart Lock Touch & Wi-Fi (T8520) locks and unlocks, and a Floodlight Cam T8423 no longer ignores guard mode changes.
- **Less memory and disk use on installs that run for a long time.** The plugin kept an ID for every Eufy notification it ever received and saved the whole list after each new one.

## [2.1.0]

- **Battery cameras and doorbells are recognized when you add them.** camera.ui then sets up a battery camera so it can sleep. Needs camera.ui 2.4.0.
- **The live view freezes less often.** Frames that arrive late, in a burst or cut between two network packets no longer stop the picture until the next full frame. After a frame is lost for good, the picture holds until the next full frame instead of showing grey smears.
- **A camera that went silent is noticed and reconnected**, so the live view no longer stays stuck on it. A camera on a power supply that accepts a live view but sends no picture gets a new connection after a few seconds instead of 20.
- **Closing the live view of a camera without a HomeBase stops its stream.** The camera kept streaming, and a light that follows the stream stayed on.
- **Cameras behind a HomeBase 3 keep streaming.** After a while every new live view failed until the connection was rebuilt.
- **Detections and doorbell presses come in more reliably.** The plugin signs up for Eufy notifications the way the Eufy app does. When that fails at startup it tries again, until now nothing came in until a restart. With debug logging on, every Eufy notification shows up in the log.
- **Cameras behind a HomeBase 2 show the picture of their latest event**, also when the event arrives before its picture. Some pictures that stayed empty show up now too.
- **Cameras behind a HomeBase S1 Pro (T9000) show a live view**, one camera at a time and without sound, on a 64-bit system. The siren of more cameras behind it can be triggered, among them the SoloCam S220 and L20, eufyCam 2C, Video Doorbell Dual and Indoor Cam. These cameras no longer offer RTSP, which never worked there.
- **The Video Doorbell C31 shows a live view**, without sound and on a 64-bit system.
- **PoE cameras behind their recorder show a live view with sound**, among them the PoE S4 and E40, on a 64-bit system.
- **More devices work as in the Eufy app.** The siren of a HomeBase 3 can be triggered, the PoE S4 behind its recorder shows up as a camera, and a Video Doorbell Dual behind a HomeBase shows the split picture instead of a small inset. The Baby Monitor E21 can pan and tilt, and the spotlight of an eufyCam E330 Pro can be switched.
- **More doorbells ring in camera.ui**, also when their name does not say doorbell. Among them the Video Doorbell T8210C and Video Doorbell Dual T8213, the Wired Doorbell, Wired Doorbell 2K Pro and Wired Doorbell Dual, and the Battery Doorbell, Battery Doorbell Slim and Battery Doorbell 2E.
- **An Indoor Cam Pan & Tilt behind a HomeBase can be turned on and off**, and its switch shows the right state. Before, "on" could turn it off. An Indoor Cam S350 behind a HomeBase can be turned on and off too.
- **The plugin stays logged in to Eufy when it moves to a worker and back**, instead of asking for a new verification code.
- **Some cameras no longer log the same warning about their motion sensitivity or AI detection every ten minutes.**
- **Stopping an alarm in the Eufy app ends it in camera.ui right away.** The guard mode kept showing the alarm for up to 15 minutes.
- **No new verification code every 30 minutes.** When Eufy asked for a verification code, the plugin tried to log in again every 30 minutes, and Eufy sent a new code each time.
- **The SoloCam S220 no longer shows pan and tilt controls** it does not have.
- **The Smoke Alarm E10 shows up as a smoke sensor** instead of a camera.
- **The guard mode of an Indoor Cam T8410C can be changed.** Every change failed before.
- **Changing the country in the plugin settings logs in again.** The plugin kept the session of the old country, a verification code may be asked for.
- **The Video Smart Lock S330 behind a HomeBase 3 locks and unlocks.** It refused every command before. When the lock does not turn, camera.ui shows its real state again after a few seconds.
- Bump camera.ui engine and SDK

## [2.0.4]

- Detections that come in as Eufy notifications reach their camera. Many of them were dropped because the notification could not be assigned to a device
- Cameras connect more reliably when the direct connection has to pass a router
- The Wall Light Cam S100 no longer cuts its live view about once a minute
- The light of the Floodlight Cam T8423 can be switched
- Bump camera.ui engine and SDK

## [2.0.3]

- The HomeBase T9000 is recognized as a HomeBase. It showed up as a camera before, without guard mode, and the cameras behind it did not find their station

## [2.0.2]

- **Log in again once.** The update brings a fix for a login that eufy's gateway rejected, and the stored session does not carry what that fix needs. A verification code may be asked for. Go to Plugins > Eufy and Log in again.
- Snapshots from an event need a fraction of the memory they used to
- The guard mode of a camera without a HomeBase, like the Indoor Cam Pan & Tilt, can be changed again. The change hung and never reached the camera
- More Eufy smart locks show whether they are locked, and the state follows along when the lock is used
- No light control on cameras that have none. A battery doorbell reports the spotlight setting without having a lamp, so camera.ui showed a light switch that answered every press with an error. Cameras whose spotlight this plugin cannot switch no longer offer one.

## [2.0.1]

- Cameras on a power supply, like the Floodlight Cam and Indoor Cam, no longer show a battery stuck at 100%
- Cameras behind one HomeBase stream at the same time without taking turns, and a snapshot no longer holds up the live view
- The Wired Doorbell 2K is recognized as a doorbell

## [2.0.0]

- **Rebuilt on the new Eufy SDK.** The plugin now uses the same cloud and P2P protocol as the current Eufy app. Log in again once in the plugin settings, a verification code may be asked for. Needs camera.ui 2.2.3 and Node.js 24.5 or newer, which the desktop app and the Docker image already ship
- **Eufy sensors come to camera.ui.** Entry sensors, motion sensors, locks, leak, smoke and CO sensors and the guard mode and siren of a HomeBase show up on the Sensors page to adopt
- **Camera controls.** Spotlight with brightness, siren, pan and tilt with presets, turning the camera on or off and the guard mode of cameras without a HomeBase appear as controls where the camera supports them
- **More detections.** Unknown people, pets, sounds and crying come in as detections next to motion, people and vehicles
- **Live view.** A new viewer starts from the last keyframe, and two cameras behind one HomeBase can stream at the same time
- **Snapshots from the last event.** The picture of the latest Eufy notification is used without waking a battery camera, a fresh picture is taken only when asked for
- The stream mode is set per camera: P2P for every camera, RTSP where the camera or HomeBase offers it. Home name, device name and the local only option are gone

## [1.2.4]

- Updated camera.ui engine

## [1.2.3]

- Updated camera.ui engine and deps

## [1.2.1]

- Updated camera.ui engine

## [1.2.0]

- The live stream duration field steps in 10s increments
- Bump camera.ui SDK, requires camera.ui 2.0.23 or newer

## [1.1.5]

- Cleanup

## [1.1.4]

- Bump camera.ui engine and SDK

## [1.1.3]

- Bugfixes and improvements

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