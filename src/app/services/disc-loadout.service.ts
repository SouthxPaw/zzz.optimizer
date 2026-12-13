import { Injectable, PLATFORM_ID, Inject } from '@angular/core';
import { isPlatformBrowser } from '@angular/common';
import { BehaviorSubject } from 'rxjs';
import { DiscLoadout } from '../models/disc-loadout.model';
import { Disc } from '../models/disc.model';

/**
 * Service for managing disc loadouts
 * Loadouts are one shared list that can be applied to any agent
 */
@Injectable({
  providedIn: 'root'
})
export class DiscLoadoutService {
  private loadoutsSubject = new BehaviorSubject<DiscLoadout[]>([]);

  private readonly STORAGE_KEY = 'zzz-optimizer-disc-loadouts';
  readonly MAX_LOADOUTS = 50;

  constructor(@Inject(PLATFORM_ID) private platformId: Object) {
    this.loadLoadouts();
  }

  /**
   * Load all disc loadouts from localStorage
   */
  private loadLoadouts(): void {
    if (!isPlatformBrowser(this.platformId)) {
      this.loadoutsSubject.next([]);
      return;
    }

    try {
      const loadoutsJson = localStorage.getItem(this.STORAGE_KEY);
      if (loadoutsJson) {
        const loadouts = JSON.parse(loadoutsJson);

        // Convert date strings back to Date objects
        loadouts.forEach((loadout: DiscLoadout) => this.reviveDates(loadout));

        this.loadoutsSubject.next(loadouts);
      }
    } catch (error) {
      console.error('[DiscLoadoutService] Error loading loadouts:', error);
      this.loadoutsSubject.next([]);
    }
  }

  /**
   * Save loadouts to localStorage. Returns false if the browser refused the
   * write (storage full, or blocked in some private modes).
   */
  private saveLoadouts(): boolean {
    if (!isPlatformBrowser(this.platformId)) {
      return true;
    }

    try {
      const loadouts = this.loadoutsSubject.value;
      localStorage.setItem(this.STORAGE_KEY, JSON.stringify(loadouts));
      return true;
    } catch (error) {
      console.error('[DiscLoadoutService] Error saving loadouts:', error);
      return false;
    }
  }

  /**
   * Get all loadouts
   */
  getAllLoadouts(): DiscLoadout[] {
    return this.loadoutsSubject.value;
  }

  /**
   * Check if the shared loadout list has room for another loadout.
   * Loadouts saved before the cap may push the count over it; those are
   * kept, only new saves are blocked.
   */
  canAddLoadout(): boolean {
    return this.loadoutsSubject.value.length < this.MAX_LOADOUTS;
  }

  /**
   * Get remaining loadout slots
   */
  getRemainingSlots(): number {
    return Math.max(0, this.MAX_LOADOUTS - this.loadoutsSubject.value.length);
  }

  /**
   * Save a new loadout. Loadouts are shared across all agents.
   */
  saveLoadout(name: string, equippedDiscs: { [slot: string]: Disc }): DiscLoadout | null {
    if (!this.canAddLoadout()) {
      console.warn('[DiscLoadoutService] Max loadouts reached');
      return null;
    }

    // Validate loadout name
    if (!name || name.trim().length === 0) {
      console.warn('[DiscLoadoutService] Invalid loadout name');
      return null;
    }

    const newLoadout: DiscLoadout = {
      id: this.generateId(),
      name: name.trim(),
      equippedDiscs: { ...equippedDiscs },
      createdAt: new Date(),
      updatedAt: new Date()
    };

    const loadouts = [...this.loadoutsSubject.value, newLoadout];
    this.loadoutsSubject.next(loadouts);
    this.saveLoadouts();

    console.log('[DiscLoadoutService] Saved loadout:', newLoadout.name);
    return newLoadout;
  }

  /**
   * Delete a loadout
   */
  deleteLoadout(id: string): boolean {
    const loadouts = this.loadoutsSubject.value;
    const loadout = loadouts.find(l => l.id === id);

    if (!loadout) {
      console.warn('[DiscLoadoutService] Loadout not found:', id);
      return false;
    }

    // Remove from array
    const newLoadouts = loadouts.filter(l => l.id !== id);
    this.loadoutsSubject.next(newLoadouts);
    this.saveLoadouts();

    console.log('[DiscLoadoutService] Deleted loadout:', id);
    return true;
  }

  /**
   * Validate a loadout - check if all discs still exist in the provided disc inventory
   * Returns object with validation results and list of missing disc slots
   */
  validateLoadout(loadout: DiscLoadout, availableDiscs: Disc[]): {
    isValid: boolean;
    missingSlots: string[];
    availableSlots: string[];
  } {
    const missingSlots: string[] = [];
    const availableSlots: string[] = [];

    // Create a Set of available disc UIDs for quick lookup
    const availableDiscUids = new Set(availableDiscs.map(d => d.uid));

    // Check each disc in the loadout
    Object.entries(loadout.equippedDiscs).forEach(([slot, disc]) => {
      if (availableDiscUids.has(disc.uid)) {
        availableSlots.push(slot);
      } else {
        missingSlots.push(slot);
      }
    });

    return {
      isValid: missingSlots.length === 0,
      missingSlots,
      availableSlots
    };
  }

  /**
   * Merge loadouts from a build export file (for build import/export service).
   * A loadout whose id already exists replaces it and does not count toward
   * the cap. New loadouts are added only while the list is under
   * MAX_LOADOUTS; the rest are skipped. Writes localStorage once.
   * If that write fails, the list is left as it was and saved is false.
   */
  importLoadoutList(incoming: DiscLoadout[]): { imported: number; skipped: number; saved: boolean } {
    const merged = [...this.loadoutsSubject.value];
    const indexById = new Map(merged.map((l, i) => [l.id, i]));
    let imported = 0;
    let skipped = 0;

    for (const loadout of incoming) {
      const existingIndex = indexById.get(loadout.id);
      if (existingIndex === undefined && merged.length >= this.MAX_LOADOUTS) {
        skipped++;
        continue;
      }

      this.reviveDates(loadout);
      if (existingIndex !== undefined) {
        merged[existingIndex] = loadout;
      } else {
        indexById.set(loadout.id, merged.length);
        merged.push(loadout);
      }
      imported++;
    }

    if (imported === 0) {
      return { imported, skipped, saved: true };
    }

    const previous = this.loadoutsSubject.value;
    this.loadoutsSubject.next(merged);
    if (!this.saveLoadouts()) {
      this.loadoutsSubject.next(previous);
      return { imported: 0, skipped, saved: false };
    }
    return { imported, skipped, saved: true };
  }

  /**
   * Put back an exact earlier list, ignoring the cap: used to undo a failed
   * import, and a list from before the cap may hold more than MAX_LOADOUTS.
   * Returns false if it could not be saved.
   */
  restoreLoadouts(loadouts: DiscLoadout[]): boolean {
    this.loadoutsSubject.next([...loadouts]);
    return this.saveLoadouts();
  }

  /**
   * Clear all loadouts (for data management)
   */
  clearAllLoadouts(): void {
    this.loadoutsSubject.next([]);
    this.saveLoadouts();
    console.log('[DiscLoadoutService] All loadouts cleared');
  }

  /**
   * Turn stored date strings back into Dates. A missing or unreadable date
   * falls back to now, because the date pipe in the modal throws on an
   * invalid Date.
   */
  private reviveDates(loadout: DiscLoadout): void {
    const toDate = (value: unknown): Date => {
      const date = new Date(value as string);
      return isNaN(date.getTime()) ? new Date() : date;
    };
    loadout.createdAt = toDate(loadout.createdAt);
    loadout.updatedAt = toDate(loadout.updatedAt);
  }

  /**
   * Generate a unique ID for a new loadout
   */
  private generateId(): string {
    return 'loadout_' + Date.now() + '_' + Math.random().toString(36).substr(2, 9);
  }
}
