import type { CameraUiBuildOptions } from '@camera.ui/cli';

const mode = process.env.MODE || 'production';

const config: CameraUiBuildOptions = {
  input: ['src/index.ts'],
  mode: mode === 'development' ? 'development' : 'production',
  additionalFiles: ['node_modules/@mega-yfue/eufy-sdk/dist/model/capabilities/bundle-wires.generated.bin'],
};

export default config;
