import { Disc } from './disc.model';

/**
 * Disc Loadout Model
 * A saved disc configuration, shared across all agents
 * Allows users to save and load disc setups quickly
 */
export interface DiscLoadout {
  /** Unique identifier for the loadout */
  id: string;

  /** User-defined name for the loadout (e.g., "Crit DPS", "Energy Regen") */
  name: string;

  /**
   * Legacy: loadouts used to belong to one agent. Older saves and export
   * files may still carry this; it is no longer written or read.
   */
  agentId?: string;

  /** Dictionary of equipped discs by slot (Drive1-Drive6) */
  equippedDiscs: { [slot: string]: Disc };

  /** When the loadout was created */
  createdAt: Date;

  /** When the loadout was last updated */
  updatedAt: Date;
}
