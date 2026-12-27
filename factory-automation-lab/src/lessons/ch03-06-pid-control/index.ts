import type { Lesson } from '@/types';
import { sceneHost } from '@/ui';
import { meta } from './meta';
import { quiz, steps } from './content';
import { tankScene } from './tankScene';
import { tuneScene } from './tuneScene';
import { faultsScene } from './faultsScene';

const lesson: Lesson = {
  meta,
  steps,
  quiz,
  mount: (host, ctx) => sceneHost(host, ctx, {
    steps: ['tank', 'tank', 'tank', 'tank', 'tune', 'faults', 'faults'],
    scenes: { tank: tankScene, tune: tuneScene, faults: faultsScene },
  }),
};

export default lesson;
