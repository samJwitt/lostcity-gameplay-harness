import type { Spot } from './world.ts';

/** One part of getting something, as a guide would say it. */
export interface FindPart {
  take?: string;
  interact?: string;
  option?: string;
  use?: string;
  on?: string;
  /** Null: at the spot that was chosen. */
  at: Spot | null;
}

/** Something that is had without a skill: it lies about, it grows, or an animal or a mill gives it. */
export interface Find {
  item: string;
  how: 'lies there' | 'picked' | 'from an animal' | 'milled';
  /** What each one uses up. */
  takes: string[];
  /** What has to be carried, and is kept. */
  keeps: string[];
  /** What is done for each one. */
  each: FindPart[];
  /** What is done for each one after all of that, such as to fill the pots. */
  after: FindPart[];
  /** Where that can be done, and how many there are close together. */
  spots: (Spot & { count: number })[];
  /** Ticks until one that was taken is there again. */
  every: number;
}
