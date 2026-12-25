/**
 * zh-TW wording for solver and device warnings, kept apart from the simulation logic.
 * The wiring lab shows these in its status banner; lessons may use them in their own UI.
 */
import type { CircuitWarning } from './circuit';

/**
 * One zh-TW sentence for a warning. `nameOf` turns a device id into the name the learner sees
 * (for example the title on the wiring bench); by default the id itself is used.
 */
export function describeWarning(w: CircuitWarning, nameOf: (deviceId: string) => string = (id) => id): string {
  const name = w.deviceId ? nameOf(w.deviceId) : '';
  const ch = w.channel ?? 0;
  switch (w.code) {
    case 'not-converged':
      return `電路無法穩定${name ? `：${name} 不斷來回切換` : ''}（例如繼電器用自己的常閉接點切斷自己的線圈）。請檢查接線。`;
    case 'short-circuit':
      return `短路！${name} 的輸出被直接短接，已保護關斷。排除短路後點一下電源供應器重置。`;
    case 'psu-overload':
      return `${name} 過載保護關斷：負載電流超過額定值。減少負載後點一下電源供應器重置。`;
    case 'psu-current-limit':
      return `${name} 進入限流狀態，輸出電壓被拉低。`;
    case 'fuse-blown':
      return `保險絲 ${name} 已熔斷。排除故障後點一下保險絲更換。`;
    case 'breaker-tripped':
      return `斷路器 ${name} 已跳脫。排除故障後點一下把手復歸。`;
    case 'do-overload':
      return `${name} 的輸出 Q${ch} 過電流，通道已自動關斷。排除過載後需要重置該通道。`;
    case 'contact-overload':
      return `${name} 的繼電器接點 ${ch} 電流超過額定值：實際設備的接點會燒毀或熔接。`;
    case 'sensor-overload':
      return `${name} 的輸出過載（超過額定負載電流），感測器已自動關斷輸出。`;
    case 'ai-overcurrent':
      return `${name} 的 AI${ch} 輸入電流過大，實際模組可能燒毀：電流輸入不可直接跨接電源。`;
    case 'ao-overload':
      return `${name} 的 AO${ch} 輸出被限流：負載阻抗太低或輸出短路。`;
    default:
      return name ? `${name}：${w.detail}` : w.detail;
  }
}

/**
 * zh-TW sentences for a whole warning list, without repeating the consequence of a short
 * circuit (`psu-overload` is dropped when the same supply also reports `short-circuit`).
 */
export function describeWarnings(warnings: readonly CircuitWarning[], nameOf?: (deviceId: string) => string): string[] {
  const shorted = new Set(warnings.filter((w) => w.code === 'short-circuit').map((w) => w.deviceId));
  return warnings
    .filter((w) => !(w.code === 'psu-overload' && shorted.has(w.deviceId)))
    .map((w) => describeWarning(w, nameOf));
}

/** True for warnings that mean "something was shut down or damaged" (as opposed to a limit being active). */
export function isFaultWarning(w: CircuitWarning): boolean {
  return w.code !== 'psu-current-limit' && w.code !== 'ao-overload';
}
