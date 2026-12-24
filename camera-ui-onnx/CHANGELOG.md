## [1.3.9]

- **Detection on the CPU needs much less of it.** Between two pictures the plugin no longer keeps the CPU busy. Most noticeable on small systems such as an Intel N100. With a GPU little changes.

## [1.3.8]

- **Takes less disk space.** Prepared models from older versions are deleted at the start.

## [1.3.7]

**Needs camera.ui 2.6.7.**

- **The settings explain the option you pick.** The text below a model field says which model Default and Global use. For Execution Provider it explains Auto and TensorRT.

## [1.3.6]

- **A GPU the plugin cannot use now shows in the log.** When the CUDA or TensorRT libraries were missing, detection quietly ran on the CPU. The plugin now warns and says which image or libraries it needs.
- No more thread affinity errors in the log when the plugin runs in a container limited to some CPU cores, such as an LXC container

## [1.3.5]

**Needs camera.ui 2.6.2 to load models on demand.** With an older version the plugin loads every model at the start, as before.

- **Models load only when a camera uses them.** A model no camera needs anymore frees its memory, for example after you remove a camera or pick another model.
- Changing the Execution Provider or downloading the models again frees the memory of the old models right away

## [1.3.4]

- **Models can be set once for all cameras.** The plugin settings now have a model for objects, faces, plates, plate reading and segmentation, and every camera set to Global uses it. A camera keeps its own model when you pick one in its detector settings.
- **Tidier plugin settings.**
  - Models and hardware have their own tabs
  - Default and the Execution Provider choices (Auto, CPU, CUDA, TensorRT) start with a capital letter

## [1.3.3]

**Needs camera.ui 2.6.0.**
- **Uses less GPU memory with the CUDA Execution Provider.** Detection runs as fast as before.

## [1.3.2]

- Shows as incompatible on Alpine and other musl-based Linux systems instead of failing to install (camera.ui 2.5.0 and later)
- Update dependencies

## [1.3.1]

- **Changing the Execution Provider or downloading the models again also reloads the face landmark model.** It kept running on the old setting until the plugin restarted.
- Bump camera.ui engine and SDK

## [1.3.0]

**Needs camera.ui 2.3.0.** Pick this plugin for each camera as Person Re-ID, to find people whose face is not visible, and as Segmentation, to outline what you click: camera settings, Plugins, Detections. The plugin downloads the models on the first start.
- **Finds people by their clothing.** With the NVR plugin, a click on a person in the player finds the people who look most alike, also when the face is not visible. The plugin page does the same for a picture you upload.
- **Outlines what you click.** With the NVR plugin, the person or vehicle you click in the player gets its outline. The plugin page outlines every person, vehicle and animal in a picture.
- **Each object is reported once, and camera.ui applies your confidence settings.** Less certain detections are passed on too. camera.ui only uses them to keep following what it already tracks. Events and notifications still start only above your confidence settings.
- **Tells the NVR how clear a face picture is.** With the NVR plugin, unclear faces stay out of Unknown Faces and the Faces view marks unclear training pictures.

## [1.2.15]

**Needs camera.ui 2.2.5.** After the update, pick this plugin as Face Recognition for each camera: camera settings, Plugins, Detections. Faces are detected but not named until then. The plugin downloads its new face models on the first start.
- **Face recognition is a sensor of its own and lines the face up before it recognizes it.** It recognizes far more people, and a face seen from the side or steeply from above gets no name instead of a wrong one. The recognition model is set once for the plugin, the NVR embeds the enrolled pictures again by itself.
- Updated camera.ui engine

## [1.2.14]

- Updated camera.ui engine

## [1.2.13]

- **TensorRT rebuilds its engines faster after a model or plugin update.** The kernel timing measurements are kept next to the engine cache.
- **A missing TensorRT runtime now points to the right image.** With the tensorrt provider selected, the log names the `:nvidia-tensorrt` image that ships the libraries.
- Minor bugfixes

## [1.2.12]

- **When CUDA cannot load, the log now says which Docker image fits.** This plugin needs the CUDA 13 libraries (Docker image `:nvidia`, host driver 580 or newer). On a CUDA 12 setup, use the `:nvidia-cuda12` image with the ONNX Legacy plugin.

## [1.2.11]

- **License plates are read again.** Every read was scored as unreadable and dropped before it reached an event, whatever the camera saw. If you lowered the reading confidence in the camera settings to work around it, put it back.

## [1.2.9]

- A second CLIP model is available for the semantic search, and the model is a single plugin setting now instead of a per-camera choice. After switching, the recordings view offers to reindex existing events so old footage stays searchable.
- Object detection follows the per-type confidence values (person, vehicle, animal) from the camera settings

## [1.2.8]

- The confidence thresholds are gone from the plugin settings. Object, face and plate detection now use the values from the camera's detection settings, so they are set in one place and a change takes effect right away.
- The plugin reports which model it loaded and which device it runs on, so camera.ui can show it in the camera metrics.

## [1.2.6]

- Updated camera.ui engine

## [1.2.5]

- **The recommended face detection model changed.** Behind the "default" option there is now a stronger model: on test footage it finds a face in 82% of frames where the previous one managed 30%, and it stops mistaking the back of a head for a face. Your current selection stays untouched. New installs get it right away; on an existing one, pick "default" in the model list or use Reset to Defaults. A face check then costs about twice the compute, and only runs when a person was seen.

## [1.2.4]

- **A "Reset to Defaults" button in every settings section.** One click puts all values of that section back to the defaults, models included.
- **A new "default" choice in every model dropdown.** It follows the recommended model for that task, so plugin updates can improve the pick automatically. Choosing a concrete model still pins it. Existing setups keep their current selection.
- **Five new face detection models.** Small and medium tiers plus 640 px variants of each size (t, s, m). The 640 models catch small and distant faces the 320 px default misses, at a higher compute cost. The default model stays unchanged.

## [1.2.3]

- The plugin moved to the CUDA 13 runtime (onnxruntime-gpu 1.28). The RTX 50 series now runs with native kernels instead of relying on a JIT fallback. Your system needs CUDA 13, cuDNN 9 for CUDA 13 and NVIDIA driver 580 or newer.
- NVIDIA GPUs before the GTX 1650 (Maxwell, Pascal, Volta) lost GPU support in CUDA 13. Use the new sibling plugin "ONNX Legacy" on those cards, it stays on the CUDA 12 runtime and keeps them on the GPU. Also the right choice if you want to keep an installed CUDA 12 toolkit. The log points to it when GPU inference fails.

## [1.2.2]

- Fixed license plate detection failing whenever exactly one plate was in the frame. The log showed "License plate detection error: invalid index to scalar variable" and the plate was not read. Two or more plates worked fine.

## [1.2.1]

- CUDA works again on Linux and Windows. The fix from 1.2.0 was undone shortly before the release, so the CPU runtime was installed next to the GPU one again and overwrote it. Detection then stayed on the CPU no matter what the Execution Provider setting said.
- The log says it now when the selected provider is missing from the installed runtime, instead of quietly running on the CPU.

## [1.2.0]

- CPU models load faster after the first start. The optimized model graph is kept on disk and reused instead of being rebuilt on every plugin start.
- Fixed the "Re-download Models" button doing nothing. Pressing it failed with a handler error in the log.
- CUDA works again. The plugin installed both the GPU and the CPU runtime on Linux and whichever landed last won, so detection often stayed on the CPU no matter what the Execution Provider setting said. Linux x86 now gets exactly the GPU-enabled runtime, CPU inference included
- Bump camera.ui SDK, requires camera.ui 2.0.23 or newer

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

- Removed the CoreML execution provider; "auto" now selects CUDA on Linux/Windows x86_64 and CPU otherwise
- Tuned CUDA provider options (heuristic conv algorithm search, max cuDNN workspace) for faster inference
- Failed model initialization is now logged and surfaced and the failed model is evicted from cache so the next request retries; batched warm-up continues when one model fails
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