import type { Lesson } from '@/types';
import { sceneHost } from '@/ui';
import { meta } from './meta';
import { quiz, steps } from './content';
import { buttonScene } from './buttonScene';
import { mismatchScene, npnScene, pnpScene } from './sensorScenes';
import { stopScene } from './stopScene';
import { twoWireScene } from './twoWireScene';

const lesson: Lesson = {
  meta,
  steps,
  quiz,
  // One scene per step; the checklist of step 7 keeps the two-wire bench of step 6.
  mount: (host, ctx) => sceneHost(host, ctx, {
    steps: ['button', 'pnp', 'npn', 'mismatch', 'stop', 'twoWire', 'twoWire'],
    scenes: { button: buttonScene, pnp: pnpScene, npn: npnScene, mismatch: mismatchScene, stop: stopScene, twoWire: twoWireScene },
  }),
};

export default lesson;
