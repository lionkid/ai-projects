import type { Lesson } from '@/types';
import { sceneHost } from '@/ui';
import { meta } from './meta';
import { quiz, steps } from './content';
import { benchScene } from './benchScene';
import { sortScene } from './sortScene';

const lesson: Lesson = {
  meta,
  steps,
  quiz,
  // One scene key per step. Neighbouring steps with the same key share one scene, so the
  // wiring from step 2 is still there when the learner picks up the multimeter in step 3.
  mount: (host, ctx) => sceneHost(host, ctx, {
    steps: ['bench', 'bench', 'bench', 'sort', 'sort'],
    scenes: { bench: benchScene, sort: sortScene },
  }),
};

export default lesson;
