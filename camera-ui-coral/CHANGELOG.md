## [1.3.7]

- **Coral now finds faces and license plates too.** Pick the new detectors in the camera's sensor settings. The plate text is read on the CPU. To recognize whose face it is, you still need another backend next to it. See [Object detection & AI backends](https://docs.cameraui.com/detection/ai-backends).
- **Coral can cut out the object for a search.** Segmentation runs on the Coral as well.

## [1.3.6]

**Needs camera.ui 2.6.7.**

- **The settings explain the option you pick.** The text below a model field says which model Default and Global use.

## [1.3.5]

**Needs camera.ui 2.6.2 to load models on demand.** With an older version the plugin loads every model at the start, as before.

- **Models load only when a camera uses them.** A model no camera needs anymore frees its memory, for example after you remove a camera or pick another model.

## [1.3.4]

- **The object model can be set once for all cameras.** The plugin settings now have an Object Model, and every camera set to Global uses it. A camera keeps its own model when you pick one in its detector settings.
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

- Bump camera.ui engine and SDK

## [1.3.0]

**Needs camera.ui 2.3.0.**
- **Each object is reported once, and camera.ui applies your confidence settings.** Less certain detections are passed on too. camera.ui only uses them to keep following what it already tracks. Events and notifications still start only above your confidence settings.
- **A vehicle next to a person is no longer dropped.** Overlapping boxes of different kinds both stay, as on the other AI backends.

## [1.2.10]

- Updated camera.ui engine

## [1.2.9]

- Updated camera.ui engine

## [1.2.8]

- Minor bugfixes

## [1.2.7]

- Updated deps

## [1.2.5]

- Object detection follows the per-type confidence values (person, vehicle, animal) from the camera settings

## [1.2.4]

- The confidence threshold is gone from the plugin settings. Object detection now uses the value from the camera's detection settings, so it is set in one place and a change takes effect right away.
- The plugin reports which model it loaded and which device it runs on, so camera.ui can show it in the camera metrics.

## [1.2.2]

- Updated camera.ui engine

## [1.2.1]

- **A "Reset to Defaults" button in every settings section.** One click puts all values of that section back to the defaults, models included.
- **A new "default" choice in the model dropdown.** It follows the recommended model, so plugin updates can improve the pick automatically. Choosing a concrete model still pins it. Existing setups keep their current selection.

## [1.2.0]

- Fixed the "Re-download Models" button doing nothing. Pressing it failed with a handler error in the log.
- Bump camera.ui SDK, requires camera.ui 2.0.23 or newer

## [1.1.6]

- Pick which Edge TPU runs inference when several are attached. A new device option accepts usb, pci or an index like :0. Empty keeps the previous behavior (first available).

## [1.1.5]

- Exclude downloaded models from backups

## [1.1.4]

- Cleanup

## [1.1.3]

- Bump camera.ui engine and SDK

## [1.1.2]

- Bugfixes and improvements

## [1.1.1]

- Log the model name when a detector starts loading and surface initialization failures instead of swallowing them; a failed load is now rolled back so it can be retried
- Model reloads no longer abort the whole batch when a single model fails to load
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