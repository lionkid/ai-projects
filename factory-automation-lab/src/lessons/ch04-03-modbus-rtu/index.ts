import type { Lesson } from '@/types';
import { sceneHost } from '@/ui';
import { meta } from './meta';
import { quiz, steps } from './content';
import { pollScene } from './pollScene';
import { masterScene } from './masterScene';
import { cycleScene } from './cycleScene';

const lesson: Lesson = {
  meta,
  steps,
  quiz,
  // Steps 2–5 share the master tool: what the learner wrote to TC1 in step 4 is still there in step 5.
  mount: (host, ctx) => sceneHost(host, ctx, {
    steps: ['poll', 'master', 'master', 'master', 'master', 'cycle', 'cycle'],
    scenes: { poll: pollScene, master: masterScene, cycle: cycleScene },
  }),
};

export default lesson;
