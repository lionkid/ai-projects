import type { Lesson } from '@/types';
import { sceneHost } from '@/ui';
import { meta } from './meta';
import { quiz, steps } from './content';
import { catalogScene } from './catalogScene';
import { linksScene, recapScene } from './linksScene';
import { commsScene, controlScene } from './pickScene';

const lesson: Lesson = {
  meta,
  steps,
  quiz,
  mount: (host, ctx) => sceneHost(host, ctx, {
    steps: ['catalog', 'control', 'comms', 'links', 'links', 'recap'],
    scenes: { catalog: catalogScene, control: controlScene, comms: commsScene, links: linksScene, recap: recapScene },
  }),
};

export default lesson;
