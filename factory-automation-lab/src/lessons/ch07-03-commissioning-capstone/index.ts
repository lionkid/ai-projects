import type { Lesson } from '@/types';
import { sceneHost } from '@/ui';
import { meta } from './meta';
import { quiz, steps } from './content';
import { Station } from './station';
import { benchScene } from './benchScene';
import { programScene } from './programScene';
import { driveScene } from './driveScene';
import { networkScene } from './networkScene';
import { publishScene } from './publishScene';
import { acceptanceScene } from './acceptanceScene';

const lesson: Lesson = {
  meta,
  steps,
  quiz,
  mount(host, ctx) {
    // One station for the whole lesson: each scene is a view on it, so work carries over.
    const st = new Station();
    return sceneHost(host, ctx, {
      steps: ['bench', 'bench', 'program', 'drive', 'network', 'publish', 'acceptance'],
      scenes: {
        bench: (h, c) => benchScene(h, c, st),
        program: (h, c) => programScene(h, c, st),
        drive: (h, c) => driveScene(h, c, st),
        network: (h, c) => networkScene(h, c, st),
        publish: (h, c) => publishScene(h, c, st),
        acceptance: (h, c) => acceptanceScene(h, c, st),
      },
    });
  },
};

export default lesson;
