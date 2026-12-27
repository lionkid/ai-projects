import type { Lesson } from '@/types';
import { sceneHost } from '@/ui';
import { meta } from './meta';
import { quiz, steps } from './content';
import { compareScene } from './compareScene';
import { wireScene } from './wireScene';
import { commScene, paramScene } from './driveScene';
import { tripScene } from './tripScene';
import { installScene } from './installScene';

const lesson: Lesson = {
  meta,
  steps,
  quiz,
  mount: (host, ctx) => sceneHost(host, ctx, {
    steps: ['compare', 'wire', 'params', 'params', 'trips', 'comm', 'install'],
    scenes: { compare: compareScene, wire: wireScene, params: paramScene, trips: tripScene, comm: commScene, install: installScene },
  }),
};

export default lesson;
