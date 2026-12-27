import type { Lesson } from '@/types';
import { sceneHost } from '@/ui';
import { meta } from './meta';
import { quiz, steps } from './content';
import { frameScene } from './frameScene';
import { parityScene } from './parityScene';
import { mismatchScene } from './mismatchScene';
import { ifaceScene } from './ifaceScene';

const lesson: Lesson = {
  meta,
  steps,
  quiz,
  // Steps 1–2 share the character explorer; steps 5–6 share the interface comparison (the
  // recap adds the setting-string reader on top of it).
  mount: (host, ctx) => sceneHost(host, ctx, {
    steps: ['frame', 'frame', 'parity', 'mismatch', 'iface', 'iface'],
    scenes: { frame: frameScene, parity: parityScene, mismatch: mismatchScene, iface: ifaceScene },
  }),
};

export default lesson;
