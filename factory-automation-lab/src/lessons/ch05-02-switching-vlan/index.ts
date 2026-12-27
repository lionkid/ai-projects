import type { Lesson } from '@/types';
import { sceneHost } from '@/ui';
import { meta } from './meta';
import { quiz, steps } from './content';
import { learnScene } from './learnScene';
import { vlanScene } from './vlanScene';
import { trunkScene } from './trunkScene';
import { mirrorScene } from './mirrorScene';
import { chooseScene } from './chooseScene';

const lesson: Lesson = {
  meta,
  steps,
  quiz,
  mount: (host, ctx) => sceneHost(host, ctx, {
    steps: ['learn', 'learn', 'vlan', 'trunk', 'mirror', 'choose', 'choose'],
    scenes: { learn: learnScene, vlan: vlanScene, trunk: trunkScene, mirror: mirrorScene, choose: chooseScene },
  }),
};

export default lesson;
