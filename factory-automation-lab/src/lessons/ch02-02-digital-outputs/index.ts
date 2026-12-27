import type { Lesson } from '@/types';
import { sceneHost } from '@/ui';
import { meta } from './meta';
import { quiz, steps } from './content';
import { lampScene, overloadScene } from './lampScene';
import { relayScene } from './relayScene';
import { flybackScene } from './flybackScene';
import { contactorScene } from './contactorScene';

const lesson: Lesson = {
  meta,
  steps,
  quiz,
  // The comparison table and the review keep the contactor bench of step 5.
  mount: (host, ctx) => sceneHost(host, ctx, {
    steps: ['lamp', 'overload', 'relay', 'flyback', 'contactor', 'contactor', 'contactor'],
    scenes: { lamp: lampScene, overload: overloadScene, relay: relayScene, flyback: flybackScene, contactor: contactorScene },
  }),
};

export default lesson;
