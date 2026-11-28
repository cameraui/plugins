## [1.2.9]

**Needs camera.ui 2.6.0.**
- Update dependencies

## [1.2.8]

- Shows as incompatible on Alpine and other musl-based Linux systems instead of failing to install (camera.ui 2.5.0 and later)
- Update dependencies

## [1.2.7]

- Bump camera.ui engine and SDK

## [1.2.6]

- Bump camera.ui engine and SDK

## [1.2.5]

- Updated camera.ui engine

## [1.2.4]

- Updated camera.ui engine

## [1.2.3]

- Updated camera.ui engine and deps

## [1.2.1]

- Updated camera.ui engine

## [1.2.0]

- Blur and dilation in the test form only step through odd values now, matching what the detector accepts
- Bump camera.ui SDK, requires camera.ui 2.0.23 or newer

## [1.1.5]

- Pick which OpenCL device runs motion detection. A new device option lists every detected platform and device, so multi-GPU systems can put motion on the integrated GPU. Auto keeps the previous behavior (first GPU).

## [1.1.4]

- Cleanup

## [1.1.3]

- Bump camera.ui engine and SDK

## [1.1.2]

- Bugfixes and improvements

## [1.1.1]

- Run OpenCL detector initialization and per-frame motion processing off the event loop via the thread pool executor, keeping the async pipeline responsive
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