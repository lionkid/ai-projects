import type { Lesson } from '@/types';
import { sceneHost } from '@/ui';
import { meta } from './meta';
import { quiz, steps } from './content';
import { pubsubScene } from './pubsubScene';
import { qosScene } from './qosScene';
import { statusScene } from './statusScene';
import { edgeScene } from './edgeScene';
import { sparkplugScene } from './sparkplugScene';
import { securityScene } from './securityScene';

const lesson: Lesson = {
  meta,
  steps,
  quiz,
  mount: (host, ctx) => sceneHost(host, ctx, {
    steps: ['pubsub', 'pubsub', 'qos', 'status', 'edge', 'sparkplug', 'security'],
    scenes: {
      pubsub: pubsubScene, qos: qosScene, status: statusScene,
      edge: edgeScene, sparkplug: sparkplugScene, security: securityScene,
    },
  }),
};

export default lesson;
