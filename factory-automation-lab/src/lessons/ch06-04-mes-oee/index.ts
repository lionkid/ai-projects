import type { Lesson } from '@/types';
import { sceneHost } from '@/ui';
import './lesson.css';
import { meta } from './meta';
import { quiz, steps } from './content';
import { dispatchScene } from './dispatchScene';
import { shiftScene } from './shiftScene';
import { lossScene } from './lossScene';
import { improveScene } from './improveScene';
import { definitionScene } from './definitionScene';
import { recapScene } from './recapScene';

const lesson: Lesson = {
  meta,
  steps,
  quiz,
  mount: (host, ctx) => sceneHost(host, ctx, {
    steps: ['dispatch', 'shift', 'losses', 'improve', 'definition', 'recap'],
    scenes: {
      dispatch: dispatchScene, shift: shiftScene, losses: lossScene, improve: improveScene, definition: definitionScene, recap: recapScene,
    },
  }),
};

export default lesson;
