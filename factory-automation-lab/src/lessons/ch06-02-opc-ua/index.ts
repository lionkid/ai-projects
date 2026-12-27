import type { Lesson } from '@/types';
import { sceneHost } from '@/ui';
import { meta } from './meta';
import { quiz, steps } from './content';
import { clientScene } from './clientScene';
import { subscribeScene } from './subscribeScene';
import { secureScene } from './secureScene';
import { modelScene } from './modelScene';

const lesson: Lesson = {
  meta,
  steps,
  quiz,
  // The last step returns to the secured server, so the learner can walk the whole checklist once more.
  mount: (host, ctx) => sceneHost(host, ctx, {
    steps: ['client', 'client', 'client', 'subscribe', 'secure', 'model', 'secure'],
    scenes: { client: clientScene, subscribe: subscribeScene, secure: secureScene, model: modelScene },
  }),
};

export default lesson;
