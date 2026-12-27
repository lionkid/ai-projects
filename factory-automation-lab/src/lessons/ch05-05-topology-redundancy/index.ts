import type { Lesson } from '@/types';
import { sceneHost } from '@/ui';
import { meta } from './meta';
import { quiz, steps } from './content';
import { topoScene } from './topoScene';
import { ringScene } from './ringScene';
import { recoverScene } from './recoverScene';

const lesson: Lesson = {
  meta,
  steps,
  quiz,
  mount: (host, ctx) => sceneHost(host, ctx, {
    steps: ['topo', 'ring', 'ring', 'ring', 'recover', 'ring', 'ring'],
    scenes: { topo: topoScene, ring: ringScene, recover: recoverScene },
  }),
};

export default lesson;
