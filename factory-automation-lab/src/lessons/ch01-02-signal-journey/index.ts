import type { Lesson } from '@/types';
import { sceneHost } from '@/ui';
import { meta } from './meta';
import { quiz, steps } from './content';
import { introScene } from './introScene';
import { missScene } from './missScene';
import { pollScene } from './pollScene';
import { latencyScene, recapScene } from './publishScene';

const lesson: Lesson = {
  meta,
  steps,
  quiz,
  mount: (host, ctx) => sceneHost(host, ctx, {
    steps: ['intro', 'intro', 'miss', 'poll', 'latency', 'recap'],
    scenes: { intro: introScene, miss: missScene, poll: pollScene, latency: latencyScene, recap: recapScene },
  }),
};

export default lesson;
