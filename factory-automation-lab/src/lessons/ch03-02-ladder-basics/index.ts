import type { Lesson } from '@/types';
import { sceneHost } from '@/ui';
import { meta } from './meta';
import { quiz, steps } from './content';
import { logicScene } from './logicScene';
import { motorScene } from './motorScene';
import { interlockScene } from './interlockScene';
import { srScene } from './srScene';

const lesson: Lesson = {
  meta,
  steps,
  quiz,
  // Steps 1–2 share the contact/gate boards, steps 3–4 the start/stop circuit (step 4 adds the
  // wiring of S2 through onStep), steps 6–7 the Set/Reset program.
  mount: (host, ctx) => sceneHost(host, ctx, {
    steps: ['logic', 'logic', 'motor', 'motor', 'interlock', 'sr', 'sr'],
    scenes: { logic: logicScene, motor: motorScene, interlock: interlockScene, sr: srScene },
  }),
};

export default lesson;
