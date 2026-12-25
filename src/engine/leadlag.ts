import { type PID, type TF, tf } from './tf';

/** Compensator (s + z)/(s + p). Lead when the zero is nearer the origin, lag when the pole is. */
export const leadLag = (z: number, p: number): TF => tf([1, z], [1, p]);

/**
 * The same compensator, times a gain, as a PD controller with a filter:
 * K(s + z)/(s + p) = Kz/p + Kd·s/(s/p + 1) with Kd = K(p − z)/p².
 */
export function leadLagPid(k: number, z: number, p: number): PID {
  return { kp: (k * z) / p, ki: 0, kd: (k * (p - z)) / (p * p), n: Math.abs(p - z) / z || 1 };
}

/** Largest phase it adds in degrees (negative for lag), and the frequency where it does. */
export function phasePeak(z: number, p: number): { phase: number; w: number } {
  return { phase: (Math.asin((p - z) / (p + z)) * 180) / Math.PI, w: Math.sqrt(z * p) };
}
