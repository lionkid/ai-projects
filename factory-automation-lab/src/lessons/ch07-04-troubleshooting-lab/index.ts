import type { Lesson } from '@/types';
import { sceneHost } from '@/ui';
import { meta } from './meta';
import { quiz, steps } from './content';
import { methodScene, reviewScene } from './methodScene';
import { sensorScene } from './sensorScene';
import { outputScene } from './outputScene';
import { logicScene } from './logicScene';
import { driveScene } from './driveScene';
import { commScene } from './commScene';
import { dataScene } from './dataScene';

const lesson: Lesson = {
  meta,
  steps,
  quiz,
  mount: (host, ctx) => sceneHost(host, ctx, {
    steps: ['method', 'case-electrical', 'case-output', 'case-logic', 'case-drive', 'case-comm', 'case-data', 'review'],
    scenes: {
      method: methodScene,
      'case-electrical': sensorScene,
      'case-output': outputScene,
      'case-logic': logicScene,
      'case-drive': driveScene,
      'case-comm': commScene,
      'case-data': dataScene,
      review: reviewScene,
    },
  }),
};
export default lesson;
