import type { Lesson } from '@/types';
import { sceneHost } from '@/ui';
import { meta } from './meta';
import { quiz, steps } from './content';
import { lanScene } from './lanScene';
import { faultsScene } from './faultsScene';
import { routedScene } from './routedScene';
import { planScene } from './planScene';

const lesson: Lesson = {
  meta,
  steps,
  quiz,
  mount: (host, ctx) => sceneHost(host, ctx, {
    steps: ['lan', 'lan', 'lan', 'faults', 'routed', 'plan', 'plan'],
    scenes: { lan: lanScene, faults: faultsScene, routed: routedScene, plan: planScene },
  }),
};

export default lesson;
