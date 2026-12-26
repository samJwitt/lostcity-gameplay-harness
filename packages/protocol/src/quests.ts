/** What the journal says of a quest at one stage. */
export interface JournalStage {
  /** The game's number for how far the quest is. */
  at: number;
  /** The texts that it may show, with an empty bag and with a full one. */
  texts: string[];
}

/** What the game's own files say of a quest. */
export interface QuestFacts {
  /** As the scripts call it, such as `cook`. */
  key: string;
  /** As the list in the game shows it. */
  name: string;
  /** The script's variable for how far it is. */
  variable: string;
  /** The number of that variable once the quest is done. */
  complete: number;
  /** Quest points that it gives. */
  points: number;
  stages: JournalStage[];
  /** Experience that it gives. */
  xp: Record<string, number>;
  /** Items that it gives at the end. */
  items: Record<string, number>;
}
