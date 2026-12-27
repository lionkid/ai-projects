import type { Lesson } from '@/types';
import { sceneHost } from '@/ui';
import { meta } from './meta';
import { quiz, steps } from './content';
import { scanScene } from './scanScene';
import { pulseScene } from './pulseScene';
import { doubleScene } from './doubleScene';

const lesson: Lesson = {
  meta,
  steps,
  quiz,
  // Steps 1–3 share one PLC (the scene adds controls step by step through onStep). Steps 6–7 use
  // the same picture with a mode switch and a watchdog; a key of its own makes it a fresh scene.
  mount: (host, ctx) => sceneHost(host, ctx, {
    steps: ['scan', 'scan', 'scan', 'pulse', 'double', 'cpu', 'cpu'],
    scenes: {
      scan: (h, c) => scanScene(h, c, 'scan'),
      pulse: pulseScene,
      double: doubleScene,
      cpu: (h, c) => scanScene(h, c, 'cpu'),
    },
  }),
};

export default lesson;
