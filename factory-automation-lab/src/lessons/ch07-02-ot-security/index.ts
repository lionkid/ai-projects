import type { Lesson } from '@/types';
import { sceneHost } from '@/ui';
import { meta } from './meta';
import { quiz, steps } from './content';
import { flatScene } from './flatScene';
import { zonesScene } from './zonesScene';
import { firewallScene } from './firewallScene';
import { remoteScene } from './remoteScene';
import { hardenScene } from './hardenScene';
import { reviewScene } from './reviewScene';

const lesson: Lesson = {
  meta,
  steps,
  quiz,
  mount: (host, ctx) => sceneHost(host, ctx, {
    steps: ['flat', 'zones', 'firewall', 'remote', 'harden', 'review', 'review'],
    scenes: { flat: flatScene, zones: zonesScene, firewall: firewallScene, remote: remoteScene, harden: hardenScene, review: reviewScene },
  }),
};

export default lesson;
