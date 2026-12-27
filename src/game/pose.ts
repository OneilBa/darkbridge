/** Poses and routes shared by the actors and the crowd setup. */

export type Pose =
  | "stand"
  | "sit"
  | "sitCards"
  | "sitWrite"
  | "bars"
  | "pockets"
  | "crossed"
  | "lie"
  | "lean"
  | "rail"
  | "phone";

export interface Waypoint {
  x: number;
  z: number;
  wait?: number;
  face?: number; // heading (radians) to turn toward on arrival
  pose?: Pose;
  speed?: number;
}
