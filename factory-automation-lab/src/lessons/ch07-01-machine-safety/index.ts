import type { Lesson } from '@/types';
import { sceneHost } from '@/ui';
import { meta } from './meta';
import { quiz, steps } from './content';
import { singleScene } from './singleScene';
import { dualScene } from './dualScene';
import { stopScene } from './stopScene';

const lesson: Lesson = {
  meta,
  steps,
  quiz,
  mount: (host, ctx) => sceneHost(host, ctx, {
    steps: ['single', 'single', 'dual', 'dual', 'dual', 'stop', 'stop'],
    scenes: { single: singleScene, dual: dualScene, stop: stopScene },
  }),
};

export default lesson;
