import type { Lesson } from '@/types';
import { sceneHost } from '@/ui';
import { meta } from './meta';
import { quiz, steps } from './content';
import { tuneScene, watchScene } from './cyclicScene';
import { compareScene } from './compareScene';
import { commissionScene } from './commissionScene';
import { sortScene } from './sortScene';

const lesson: Lesson = {
  meta,
  steps,
  quiz,
  mount: (host, ctx) => sceneHost(host, ctx, {
    steps: ['watch', 'compare', 'commission', 'tune', 'tune', 'sort', 'sort'],
    scenes: { watch: watchScene, compare: compareScene, commission: commissionScene, tune: tuneScene, sort: sortScene },
  }),
};

export default lesson;
