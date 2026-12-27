import type { Lesson } from '@/types';
import { sceneHost } from '@/ui';
import { meta } from './meta';
import { quiz, steps } from './content';
import { tcpScene } from './tcpScene';
import { compareScene } from './compareScene';
import { gwSetupScene } from './gwSetupScene';
import { gwReadScene } from './gwReadScene';
import { gwTimeoutScene } from './gwTimeoutScene';
import { pathScene } from './pathScene';

const lesson: Lesson = {
  meta,
  steps,
  quiz,
  mount: (host, ctx) => sceneHost(host, ctx, {
    steps: ['tcp', 'compare', 'setup', 'read', 'timeout', 'path', 'path'],
    scenes: { tcp: tcpScene, compare: compareScene, setup: gwSetupScene, read: gwReadScene, timeout: gwTimeoutScene, path: pathScene },
  }),
};

export default lesson;
