import type { Lesson } from '@/types';
import { sceneHost } from '@/ui';
import { meta } from './meta';
import { quiz, steps } from './content';
import { diffScene } from './diffScene';
import { wireScene } from './wireScene';
import { busScene } from './busScene';
import { recapScene } from './recapScene';

const lesson: Lesson = {
  meta,
  steps,
  quiz,
  // Every bus step starts from its own installation, so any step can be opened directly.
  mount: (host, ctx) => sceneHost(host, ctx, {
    steps: ['diff', 'wire', 'polarity', 'termination', 'bias', 'distance', 'recap'],
    scenes: {
      diff: diffScene,
      wire: wireScene,
      polarity: busScene('polarity'),
      termination: busScene('termination'),
      bias: busScene('bias'),
      distance: busScene('distance'),
      recap: recapScene,
    },
  }),
};

export default lesson;
