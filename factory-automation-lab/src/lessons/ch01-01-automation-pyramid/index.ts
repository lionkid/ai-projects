import type { Lesson } from '@/types';
import { sceneHost } from '@/ui';
import { meta } from './meta';
import { quiz, steps } from './content';
import { mapScene } from './mapScene';
import { sortScene } from './sortScene';
import { flowScene } from './flowScene';
import { beyondScene } from './beyondScene';
import { timeScene } from './timeScene';

const lesson: Lesson = {
  meta,
  steps,
  quiz,
  mount: (host, ctx) => sceneHost(host, ctx, {
    steps: ['map', 'map', 'map', 'map', 'sort', 'flow', 'beyond', 'time'],
    scenes: { map: mapScene, sort: sortScene, flow: flowScene, beyond: beyondScene, time: timeScene },
  }),
};

export default lesson;
