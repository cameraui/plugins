## [1.3.10]

- **Faces in saved pictures are recognized.** A photo you add to a person and faces read again from stored pictures gave no result with NCNN.

## [1.3.9]

- **Detection needs less CPU.** Between two pictures the plugin no longer keeps the CPU busy. Most noticeable on Windows and macOS, on Windows also with a graphics card.

## [1.3.8]

- **Search your recordings by describing what you look for.** NCNN now provides CLIP, so AI Search in Recordings works with it, also on a Raspberry Pi. It covers what is recorded from this version on. See [Semantic search](https://docs.cameraui.com/detection/semantic-search).
- **Integrated Intel graphics are no longer used, detection runs on the CPU there.** Finding a person again and recognizing faces gave wrong results on them. For Intel hardware the OpenVINO plugin is the better choice.

## [1.3.7]

**Needs camera.ui 2.6.7.**

- **The settings explain the option you pick.** The text below a model field says which model Default and Global use.

## [1.3.6]

**Needs camera.ui 2.6.2 to load models on demand.** With an older version the plugin loads every model at the start, as before.

- **Models load only when a camera uses them.** A model no camera needs anymore frees its memory, for example after you remove a camera or pick another model.

## [1.3.5]

- **Models can be set once for all cameras.** The plugin settings now have a model for objects, faces, plates, plate reading and segmentation, and every camera set to Global uses it. A camera keeps its own model when you pick one in its detector settings.
- **Tidier plugin settings.**
  - Models and hardware have their own tabs
  - Default and Auto start with a capital letter like the other choices

## [1.3.4]

**Needs camera.ui 2.6.0.**
- Update dependencies

## [1.3.3]

- Update dependencies

## [1.3.2]

- **Detection on a Raspberry Pi is many times faster.** It ran on the Pi's graphics chip, now it runs on the CPU.

## [1.3.1]

- **Switching Vulkan, changing the Vulkan Device or downloading the models again also reloads the face landmark model.** It kept running on the old setting until the plugin restarted.
- Bump camera.ui engine and SDK

## [1.3.0]

**Needs camera.ui 2.3.0.** Pick this plugin for each camera as Person Re-ID, to find people whose face is not visible, and as Segmentation, to outline what you click: camera settings, Plugins, Detections. The plugin downloads the models on the first start.
- **Finds people by their clothing.** With the NVR plugin, a click on a person in the player finds the people who look most alike, also when the face is not visible. The plugin page does the same for a picture you upload.
- **Outlines what you click.** With the NVR plugin, the person or vehicle you click in the player gets its outline. The plugin page outlines every person, vehicle and animal in a picture.
- **Each object is reported once, and camera.ui applies your confidence settings.** Less certain detections are passed on too. camera.ui only uses them to keep following what it already tracks. Events and notifications still start only above your confidence settings.
- **Tells the NVR how clear a face picture is.** With the NVR plugin, unclear faces stay out of Unknown Faces and the Faces view marks unclear training pictures.

## [1.2.12]

- **The model always reads the picture it was given.** The picture could be overwritten in memory before the model read it, so an object or a face could be missed or scored wrong.

## [1.2.11]

**Needs camera.ui 2.2.5.** After the update, pick this plugin as Face Recognition for each camera: camera settings, Plugins, Detections. Faces are detected but not named until then. The plugin downloads its new face models on the first start.
- **Face recognition is a sensor of its own and lines the face up before it recognizes it.** It recognizes far more people, and a face seen from the side or steeply from above gets no name instead of a wrong one. The recognition model is set once for the plugin, the NVR embeds the enrolled pictures again by itself.
- Updated camera.ui engine

## [1.2.10]

- Updated camera.ui engine

## [1.2.9]

- Minor bugfixes

## [1.2.8]

- **License plates are read again.** Every read was scored as unreadable and dropped before it reached an event, whatever the camera saw. If you lowered the reading confidence in the camera settings to work around it, put it back.

## [1.2.6]

- Object detection follows the per-type confidence values (person, vehicle, animal) from the camera settings

## [1.2.5]

- The confidence thresholds are gone from the plugin settings. Object, face and plate detection now use the values from the camera's detection settings, so they are set in one place and a change takes effect right away.
- The plugin reports which model it loaded and which device it runs on, so camera.ui can show it in the camera metrics.

## [1.2.3]

- Updated camera.ui engine

## [1.2.2]

- **The recommended face detection model changed.** Behind the "default" option there is now a stronger model: on test footage it finds a face in 82% of frames where the previous one managed 30%, and it stops mistaking the back of a head for a face. Your current selection stays untouched. New installs get it right away; on an existing one, pick "default" in the model list or use Reset to Defaults. A face check then costs about twice the compute, and only runs when a person was seen.

## [1.2.1]

- **A "Reset to Defaults" button in every settings section.** One click puts all values of that section back to the defaults, models included.
- **A new "default" choice in every model dropdown.** It follows the recommended model for that task, so plugin updates can improve the pick automatically. Choosing a concrete model still pins it. Existing setups keep their current selection.
- **Five new face detection models.** Small and medium tiers plus 640 px variants of each size (t, s, m). The 640 models catch small and distant faces the 320 px default misses, at a higher compute cost. The default model stays unchanged.

## [1.2.0]

- Fixed the "Re-download Models" button doing nothing. Pressing it failed with a handler error in the log.
- Bump camera.ui SDK, requires camera.ui 2.0.23 or newer

## [1.1.7]

- Pick which Vulkan GPU runs inference. A new Vulkan Device option lists the detected GPUs, so multi-GPU systems can pin detection to a specific card. Auto keeps the previous behavior.

## [1.1.6]

- No more "dlopen failed libvulkan.so.1" spam on systems without Vulkan. The GPU probe is skipped when the Vulkan library is not installed, inference runs on CPU as before.
- Software Vulkan devices (llvmpipe/lavapipe) no longer count as GPUs. Inference on them is slower than the plain CPU path, so setups without a real GPU stay on CPU.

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