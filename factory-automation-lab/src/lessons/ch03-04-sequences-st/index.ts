import type { Lesson } from '@/types';
import { sceneHost } from '@/ui';
import { meta } from './meta';
import { quiz, steps } from './content';
import { batchScene } from './batchScene';
import { languagesScene } from './languagesScene';

const lesson: Lesson = {
  meta,
  steps,
  quiz,
  // Each exercise starts from its own program, so every step after the second gets a fresh cell.
  mount: (host, ctx) => sceneHost(host, ctx, {
    steps: ['watch', 'watch', 'fill-b', 'mix', 'abort', 'languages', 'final'],
    scenes: {
      watch: batchScene('watch'),
      'fill-b': batchScene('fill-b'),
      mix: batchScene('mix'),
      abort: batchScene('abort'),
      languages: languagesScene,
      final: batchScene('final'),
    },
  }),
};

export default lesson;
