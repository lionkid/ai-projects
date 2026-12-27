import type { Lesson } from '@/types';
import { sceneHost } from '@/ui';
import { meta } from './meta';
import { quiz, steps } from './content';
import { labScene } from './labScene';

const lesson: Lesson = {
  meta,
  steps,
  quiz,
  // One scene key per step: every case rebuilds the installation and injects its own fault.
  mount: (host, ctx) => sceneHost(host, ctx, {
    steps: ['normal', 'a', 'b', 'c', 'd', 'e', 'f'],
    scenes: {
      normal: labScene('normal'), a: labScene('a'), b: labScene('b'), c: labScene('c'),
      d: labScene('d'), e: labScene('e'), f: labScene('f'),
    },
  }),
};

export default lesson;
