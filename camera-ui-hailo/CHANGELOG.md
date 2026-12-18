## [1.4.4]

**Needs camera.ui 2.6.7.**

- **The settings explain the option you pick.** The text below a model field says which model Default and Global use.

## [1.4.3]

**Needs camera.ui 2.6.2 to load models on demand.** With an older version the plugin loads every model at the start, as before.

- **Models load only when a camera uses them.** A model no camera needs anymore frees its memory, for example after you remove a camera or pick another model.

## [1.4.2]

- **The object model can be set once for all cameras.** The plugin settings now have an Object Model, and every camera set to Global uses it. A camera keeps its own model when you pick one in its detector settings.
- **Tidier plugin settings.**
  - Models and hardware have their own tabs
  - Default and Auto start with a capital letter like the other choices

## [1.4.1]

**Needs camera.ui 2.6.0.**
- Update dependencies

## [1.4.0]

**Needs the Hailo driver 4.24.0.** Download the current `cameraui-host.sh`, run `sudo bash cameraui-host.sh hailo` again and reboot.

- Fix installation: the plugin now brings its own HailoRT runtime and no longer needs a compiler
- Detect Hailo-8 and Hailo-8L, so a Hailo-8 runs its own model instead of the Hailo-8L one
- Shows as incompatible on Alpine and other musl-based Linux systems instead of failing to install (camera.ui 2.5.0 and later)
- Update dependencies

## [1.3.1]

- Bump camera.ui engine and SDK

## [1.3.0]

**Needs camera.ui 2.3.0.**
- **Each object is reported once, and camera.ui applies your confidence settings.** Less certain detections are passed on too. camera.ui only uses them to keep following what it already tracks. Events and notifications still start only above your confidence settings.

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

- Pick which Hailo device runs inference when several are installed. A new device dropdown lists the detected devices. Auto keeps the previous behavior.

## [1.1.5]

- Exclude downloaded models from backups

## [1.1.4]

- Cleanup

## [1.1.3]

- Bump camera.ui engine and SDK

## [1.1.2]

- Bugfixes and improvements

## [1.1.1]

- Hailo device/architecture detection now runs off the event loop, so startup no longer blocks while probing for the device
- Log the model name at load start and surface initialization failures instead of swallowing them; a failed load is now rolled back so it can be retried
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