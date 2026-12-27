import type { Lesson } from '@/types';
import { sceneHost } from '@/ui';
import './lesson.css';
import { meta } from './meta';
import { quiz, steps } from './content';
import { screenScene } from './screenScene';
import { alarmScene } from './alarmScene';
import { trendScene } from './trendScene';
import { displayScene } from './displayScene';

const lesson: Lesson = {
  meta,
  steps,
  quiz,
  // Steps 1–3 share one SCADA screen, so the level binding is still there when the pump is bound.
  mount: (host, ctx) => sceneHost(host, ctx, {
    steps: ['screen', 'screen', 'screen', 'alarm', 'trend', 'display', 'display'],
    scenes: { screen: screenScene, alarm: alarmScene, trend: trendScene, display: displayScene },
  }),
};

export default lesson;
