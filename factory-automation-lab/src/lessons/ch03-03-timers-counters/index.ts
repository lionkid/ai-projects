import type { Lesson } from '@/types';
import { sceneHost } from '@/ui';
import { meta } from './meta';
import { quiz, steps } from './content';
import { timersScene } from './timersScene';
import { edgeScene } from './edgeScene';
import { lineScene } from './lineScene';
import { scanScene } from './scanScene';
import { compareScene } from './compareScene';

const lesson: Lesson = {
  meta,
  steps,
  quiz,
  // Every step has its own machine: each exercise starts from a program prepared for it.
  mount: (host, ctx) => sceneHost(host, ctx, {
    steps: ['ton', 'tof', 'edge', 'count', 'kick', 'scan', 'compare'],
    scenes: {
      ton: timersScene('ton'),
      tof: timersScene('tof'),
      edge: edgeScene,
      count: lineScene('count'),
      kick: lineScene('kick'),
      scan: scanScene,
      compare: compareScene,
    },
  }),
};

export default lesson;
