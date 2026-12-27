import type { Lesson } from '@/types';
import { sceneHost } from '@/ui';
import { meta } from './meta';
import { quiz, steps } from './content';
import { offsetScene } from './offsetScene';
import { explorerScene } from './explorerScene';
import { bitsScene } from './bitsScene';
import { tagsScene } from './tagsScene';

const lesson: Lesson = {
  meta,
  steps,
  quiz,
  // Steps 5–7 share the tag table: the finished table is what the learner breaks on purpose in step 6.
  mount: (host, ctx) => sceneHost(host, ctx, {
    steps: ['offset', 'explorer', 'explorer', 'bits', 'tags', 'tags', 'tags'],
    scenes: { offset: offsetScene, explorer: explorerScene, bits: bitsScene, tags: tagsScene },
  }),
};

export default lesson;
