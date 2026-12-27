import type { Lesson } from '@/types';
import { sceneHost } from '@/ui';
import { meta } from './meta';
import { quiz, steps } from './content';
import { cabinetScene } from './cabinetScene';
import { powerScene } from './powerScene';
import { dropScene } from './dropScene';
import { emcScene } from './emcScene';
import { closingScene } from './closingScene';

const lesson: Lesson = {
  meta,
  steps,
  quiz,
  // Steps 2–3 share the 24 V distribution bench (the supply chosen in step 2 is the one that
  // has to blow the fuses in step 3); steps 6–7 share the reference boards.
  mount: (host, ctx) => sceneHost(host, ctx, {
    steps: ['cabinet', 'power', 'power', 'drop', 'emc', 'closing', 'closing'],
    scenes: { cabinet: cabinetScene, power: powerScene, drop: dropScene, emc: emcScene, closing: closingScene },
  }),
};

export default lesson;
