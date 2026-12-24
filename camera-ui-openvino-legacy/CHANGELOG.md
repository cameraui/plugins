## [1.3.8]

- **Much lower CPU load with an Intel GPU.** While the GPU works, the CPU no longer keeps a core busy waiting for it.

## [1.3.7]

- **Less memory and CPU load after an update.** With the Device on AUTO, the CPU no longer steps in while the models are prepared for the GPU or NPU. Detection starts once they are ready, which can take a few minutes the first time.
- **No more crash while models are prepared for an Intel GPU.** On Linux, the plugin could crash at the first start after an install or update. Preparing the models takes a little longer now.
- **Takes less disk space.** Prepared models from older versions are deleted at the start.

## [1.3.6]

**Needs camera.ui 2.6.7.**

- **The settings explain the option you pick.** The text below a model field says which model Default and Global use. For Device it explains AUTO.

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

- The CLIP model for the semantic search moved from the per-camera sensors to a single plugin setting.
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

- When the GPU refuses a model even here, the log no longer recommends this very plugin as the way out.

## [1.2.4]

- Initial release. Same features as the OpenVino plugin, but with the older OpenVINO 2024.6 runtime for Intel GPUs up to 10th gen Core. On those chips the current runtime fails to build its GPU code and detection silently ran on the CPU; with this plugin the models load on the GPU again.
