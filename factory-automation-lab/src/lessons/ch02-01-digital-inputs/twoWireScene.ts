import type { LessonContext } from '@/types';
import { DiModule, PowerSupply, Sensor2Wire } from '@/sim/electrical';
import { controlPanel, kv, select, simTitle, type Scene } from '@/ui';
import { WiringLab } from '@/ui/wiringLab';
import { type1Zone } from './logic';
import { messageLine, underBench } from './kit';

/** The toolkit's input resistance is fixed at construction; this scene lets the learner change it. */
class TunableDi extends DiModule {
  declare inputOhms: number;
  protected override stateKeys(): readonly string[] {
    return [...super.stateKeys(), 'inputOhms'];
  }
}

const INPUTS = {
  '4700': '4.7 kΩ（一般 24 V 輸入，約 5 mA）',
  '22000': '22 kΩ（輸入電流只有約 1 mA）',
  '100000': '100 kΩ（高阻抗輸入）',
} as const;
type InputChoice = keyof typeof INPUTS;

/** Steps 6–7: a two-wire sensor in series with the input; its leakage current meets the input resistance. */
export function twoWireScene(host: HTMLElement, _ctx: LessonContext): Scene {
  simTitle(host, '兩線式感測器', '漏電流與殘留電壓');
  const lab = new WiringLab(host, { width: 440, height: 318, minWidth: 350, multimeter: true });
  lab.add(new PowerSupply('G1'), { x: 172, y: 8, title: 'G1 電源供應器', side: 'bottom' });
  const b5 = lab.add(new Sensor2Wire('B5'), { x: 12, y: 162, title: 'B5 兩線式感測器', targetLabel: '工件' });
  const di = lab.add(new TunableDi('DI', { channels: 2, type: 'sink' }), { x: 296, y: 162, title: 'PLC 輸入' });
  lab.batch(() => {
    lab.wire('G1.L+', 'B5.BN', { fixed: true });
    lab.wire('B5.BU', 'DI.I0', { fixed: true });
    lab.wire('DI.COM', 'G1.M', { fixed: true });
  });

  const box = underBench(lab);
  const panel = controlPanel(box, { compact: true });
  select<InputChoice>(panel, {
    label: '輸入點的內阻',
    options: (Object.keys(INPUTS) as InputChoice[]).map((value) => ({ value, label: INPUTS[value] })),
    value: '4700',
    onChange: (v) => { di.inputOhms = Number(v); lab.update(); },
  });
  const values = kv(panel, ['I0 對 COM', '迴路電流', 'PLC 讀到']);
  const msg = messageLine(box, '兩線式感測器和輸入點串聯，沒有自己的電源線。點工件讓它靠近、移開，比較兩種狀態下 I0 的電壓。');

  lab.onSolved = () => {
    const volts = di.channelVolts(0);
    const on = di.channelOn(0);
    const zone = type1Zone(volts);
    values.set('I0 對 COM', `${volts.toFixed(1)} V`);
    values.set('迴路電流', `${Math.abs(di.channelMilliamps(0)).toFixed(2)} mA`);
    values.set('PLC 讀到', on ? 'ON' : 'OFF');
    if (b5.detecting) {
      if (b5.belowHoldingCurrent) {
        msg.say(`感測器導通了，但迴路電流只有 ${Math.abs(di.channelMilliamps(0)).toFixed(2)} mA，低於它維持動作所需的最小負載電流：實際上它可能動作不穩。`, 'warn');
      } else {
        msg.say(`感測器導通：自己留下幾伏特（殘留電壓），其餘 ${volts.toFixed(1)} V 落在輸入點上，高於 15 V，判定為 ON。`, 'ok');
      }
    } else if (zone === 'off') {
      msg.say(`感測器沒有動作，但仍有一點漏電流流過輸入點，留下 ${volts.toFixed(1)} V。低於 5 V，PLC 仍然判定為 OFF：這個搭配沒有問題。`, 'ok');
    } else if (zone === 'undefined') {
      msg.say(`感測器沒有動作，I0 卻有 ${volts.toFixed(1)} V：落在 5–15 V 之間，標準不保證輸入會判成 ON 還是 OFF。這種搭配不能用。`, 'warn');
    } else {
      msg.say(`感測器沒有動作，I0 卻有 ${volts.toFixed(1)} V，PLC 讀到 ON：漏電流在高內阻上堆出了足夠的電壓，這是假訊號。`, 'warn');
    }
  };
  lab.update();

  return {
    destroy() {
      lab.destroy();
    },
  };
}
