import type { Lesson } from '@/types';
import { sceneHost } from '@/ui';
import { meta } from './meta';
import { quiz, steps } from './content';
import { loopScene } from './loopScene';
import { scaleScene } from './scaleScene';
import { budgetScene } from './budgetScene';
import { fourWireScene } from './fourWireScene';

const lesson: Lesson = {
  meta,
  steps,
  quiz,
  // Steps 1–2 share the empty bench, 3–4 the pre-wired loop with the PLC scaling panel (so the
  // scaling the learner entered is still there when the wire is pulled), 6–7 the 4-wire bench.
  mount: (host, ctx) => sceneHost(host, ctx, {
    steps: ['loop', 'loop', 'scale', 'scale', 'budget', 'fourwire', 'fourwire'],
    scenes: { loop: loopScene, scale: scaleScene, budget: budgetScene, fourwire: fourWireScene },
  }),
};

export default lesson;
