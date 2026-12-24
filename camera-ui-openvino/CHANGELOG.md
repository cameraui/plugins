## [1.3.8]

- **Much lower CPU load with an Intel GPU.** While the GPU works, the CPU no longer keeps a core busy waiting for it.

## [1.3.7]

- **Less memory and CPU load after an update.** With the Device on AUTO, the CPU no longer steps in while the models are prepared for the GPU or NPU. Detection starts once they are ready, which can take a few minutes the first time.
- **No more crash while models are prepared for an Intel GPU.** On Linux, the plugin could crash at the first start after an install or update. Preparing the models takes a little longer now.
- **Takes less disk space.** Prepared models from older versions are deleted at the start.

## [1.3.6]

**Needs camera.ui 2.6.7.**

- **The settings explain the option you pick.** The text below a model field says which model Default and Global use. For Device it explains AUTO.
- OpenVINO 2026.5.1

## [1.3.5]

**Needs camera.ui 2.6.2 to load models on demand.** With an older version the plugin loads every model at the start, as before.

- **Models load only when a camera uses them.** A model no camera needs anymore frees its memory, for example after you remove a camera or pick another model.

## [1.3.4]

- **Models can be set once for all cameras.** The plugin settings now have a model for objects, faces, plates, plate reading and segmentation, and every camera set to Global uses it. A camera keeps its own model when you pick one in its detector settings.
- **Tidier plugin settings.**
  - Models and hardware have their own tabs
  - Default starts with a capital letter like the other choices

## [1.3.3]

**Needs camera.ui 2.6.0.**
- Update dependencies

## [1.3.2]

- Shows as incompatible on Alpine and other musl-based Linux systems instead of failing to install (camera.ui 2.5.0 and later)
- Update dependencies

## [1.3.1]

- **Changing the Device or downloading the models again also reloads the face landmark model.** It kept running on the old setting until the plugin restarted.
- Bump camera.ui engine and SDK

## [1.3.0]

**Needs camera.ui 2.3.0.** Pick this plugin for each camera as Person Re-ID, to find people whose face is not visible, and as Segmentation, to outline what you click: camera settings, Plugins, Detections. The plugin downloads the models on the first start.
- **Finds people by their clothing.** With the NVR plugin, a click on a person in the player finds the people who look most alike, also when the face is not visible. The plugin page does the same for a picture you upload.
- **Outlines what you click.** With the NVR plugin, the person or vehicle you click in the player gets its outline. The plugin page outlines every person, vehicle and animal in a picture.
- **Each object is reported once, and camera.ui applies your confidence settings.** Less certain detections are passed on too. camera.ui only uses them to keep following what it already tracks. Events and notifications still start only above your confidence settings.
- **Tells the NVR how clear a face picture is.** With the NVR plugin, unclear faces stay out of Unknown Faces and the Faces view marks unclear training pictures.

## [1.2.16]

**Needs camera.ui 2.2.5.** After the update, pick this plugin as Face Recognition for each camera: camera settings, Plugins, Detections. Faces are detected but not named until then. The plugin downloads its new face models on the first start.
- **Face recognition is a sensor of its own and lines the face up before it recognizes it.** It recognizes far more people, and a face seen from the side or steeply from above gets no name instead of a wrong one. The recognition model is set once for the plugin, the NVR embeds the enrolled pictures again by itself.
- Updated camera.ui engine

## [1.2.15]

- Updated camera.ui engine

## [1.2.14]

- Minor bugfixes

## [1.2.13]

- **License plates are read again.** Every read was scored as unreadable and dropped before it reached an event, whatever the camera saw. If you lowered the reading confidence in the camera settings to work around it, put it back.

## [1.2.11]

- A second CLIP model is available for the semantic search, and the model is a single plugin setting now instead of a per-camera choice. After switching, the recordings view offers to reindex existing events so old footage stays searchable.
- Object detection follows the per-type confidence values (person, vehicle, animal) from the camera settings

## [1.2.10]

- The confidence thresholds are gone from the plugin settings. Object, face and plate detection now use the values from the camera's detection settings, so they are set in one place and a change takes effect right away.
- The plugin reports which model it loaded and which device it runs on, so camera.ui can show it in the camera metrics.

## [1.2.8]

- Updated camera.ui engine

## [1.2.7]

- **The recommended face detection model changed.** Behind the "default" option there is now a stronger model: on test footage it finds a face in 82% of frames where the previous one managed 30%, and it stops mistaking the back of a head for a face. Your current selection stays untouched. New installs get it right away; on an existing one, pick "default" in the model list or use Reset to Defaults. A face check then costs about twice the compute, and only runs when a person was seen.

## [1.2.6]

- **A "Reset to Defaults" button in every settings section.** One click puts all values of that section back to the defaults, models included.
- **A new "default" choice in every model dropdown.** It follows the recommended model for that task, so plugin updates can improve the pick automatically. Choosing a concrete model still pins it. Existing setups keep their current selection.
- **Five new face detection models.** Small and medium tiers plus 640 px variants of each size (t, s, m). The 640 models catch small and distant faces the 320 px default misses, at a higher compute cost. The default model stays unchanged.

## [1.2.5]

- Maintenance release. The readme now points old Intel GPUs on Windows to the OpenVino Legacy plugin, no functional changes.

## [1.2.4]

- When an Intel GPU on Windows refuses to compile a model, the log now points to the new OpenVino Legacy plugin. Its older runtime still loads all models on GPUs up to 10th gen Core, where the regular plugin silently fell back to the CPU.

## [1.2.3]

- Fixed license plate detection failing whenever exactly one plate was in the frame. The log showed "License plate detection error: invalid index to scalar variable" and the plate was not read. Two or more plates worked fine.

## [1.2.2]

- Detection is roughly 50 times faster. The plugin set up your hardware for throughput, which pays off when hundreds of images are queued at once, but detection sends one frame and waits for the answer. On an Intel GPU that single frame took about a second instead of eleven milliseconds, so only one frame per second was analyzed and anyone walking past was easily missed. The setup is now tuned for a fast single answer.
- A GPU serves more cameras at once. It now works on two frames in parallel, which keeps it busy while picture data is being moved around.

## [1.2.1]

- A device that can't run a model no longer floods the log. If your GPU driver refuses a model, the log now says so in one line and names the reason, instead of dumping a multi-line driver trace for every model. Detection keeps running on the next device, as before.
- The device list in the log now includes the graphics driver version. On older Intel chips the driver decides whether the GPU can be used at all, and this is the first thing to check when models end up on the CPU.
- Older Intel GPUs get a second chance before a model drops to the CPU. If the graphics driver refuses a model, it is now retried at full precision on the same device.

## [1.2.0]

- Models now compile once instead of on every start. Compiled models are cached on disk, so a plugin restart skips the heavy GPU/NPU compilation that could stall weaker systems. The first start after an update or model change still compiles.
- The Active Hardware field shows the device inference actually runs on. With AUTO it used to freeze on the temporary CPU stage shown while the real device was still compiling in the background.
- Fixed the "Re-download Models" button doing nothing. Pressing it failed with a handler error in the log.
- Bump camera.ui SDK, requires camera.ui 2.0.23 or newer

## [1.1.7]

- Pick the exact inference device on multi-GPU systems. The device dropdown now lists every detected device individually (for example GPU.0 and GPU.1), so detection can run on a specific card instead of whatever OpenVINO picks.

## [1.1.6]

- Fixed a crash loop on machines with an Intel NPU: loading the CLIP model killed the plugin right after startup, over and over.
- Face recognition, license plate OCR and CLIP no longer fall back to the CPU. These models are now loaded with fixed input shapes, so the NPU and GPU can run them like the object detection models.

## [1.1.5]

- Exclude downloaded models from backups
- Update deps

## [1.1.4]

- Cleanup

## [1.1.3]

- Bump camera.ui engine and SDK

## [1.1.2]

- Bugfixes and improvements

## [1.1.1]

- Failed model initialization is now logged and surfaced instead of silently swallowed, and the failed model is evicted from cache so the next request retries cleanly
- Model warm-up no longer aborts when a single model fails to load; the remaining models still initialize
- Update camera.ui SDK
- Bump camera.ui engine to v2.0.5

## [1.1.0]

- Bump camera.ui engine to v2

## [1.0.4]

- Bump camera.ui engine

## [1.0.3]

- Bugfixes and improvements

## [1.0.2]

- Bugfixes and improvements

## [1.0.1]

- Bugfixes and improvements

## [1.0.0]

- Initial Release