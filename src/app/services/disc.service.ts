// services/disc.service.ts
import { Injectable, PLATFORM_ID, Inject } from '@angular/core';
import { isPlatformBrowser } from '@angular/common';
import { BehaviorSubject, Observable } from 'rxjs';
import { Disc } from '../models/disc.model';
import { DiscSlot } from '../models/agent.model';
import { DbService } from './db.service';

@Injectable({
  providedIn: 'root'
})
export class DiscService {
  private discsSubject = new BehaviorSubject<Disc[]>([]);
  public discs$: Observable<Disc[]> = this.discsSubject.asObservable();

  // Indexes so lookups are O(1)
  private discsBySlot = new Map<DiscSlot, Disc[]>();
  private discsBySet = new Map<string, Disc[]>();
  private discsByUid = new Map<string, Disc>();
  private unequippedDiscs: Disc[] = [];

  constructor(
    private db: DbService,
    @Inject(PLATFORM_ID) private platformId: Object
  ) {
    this.loadDiscsFromDb();
  }

  // Rebuild indexes when discs change
  private rebuildIndexes(discs: Disc[]): void {
    // Clear existing indexes
    this.discsBySlot.clear();
    this.discsBySet.clear();
    this.discsByUid.clear();
    this.unequippedDiscs = [];

    // Rebuild indexes
    for (const disc of discs) {
      // Index by uid - builds resolve their equipped discs through this on
      // every inventory change, so a linear scan per slot adds up.
      this.discsByUid.set(disc.uid, disc);

      // Index by slot
      if (!this.discsBySlot.has(disc.slot)) {
        this.discsBySlot.set(disc.slot, []);
      }
      this.discsBySlot.get(disc.slot)!.push(disc);

      // Index by set
      if (!this.discsBySet.has(disc.set)) {
        this.discsBySet.set(disc.set, []);
      }
      this.discsBySet.get(disc.set)!.push(disc);

      // Index unequipped
      if (!disc.equippedBy) {
        this.unequippedDiscs.push(disc);
      }
    }
  }

  private async loadDiscsFromDb(): Promise<void> {
    // Only run in browser
    if (!isPlatformBrowser(this.platformId)) {
      this.discsSubject.next([]);
      return;
    }

    try {
      const discs = await this.db.getAllDiscs();

      // Repair discs saved with typeless substats. The disc form pads to four
      // rows and older versions persisted those blanks as { type: '' }, which
      // match no weight table entry and were scored as wasted stats. Rewrite
      // the affected discs so the fix sticks rather than re-running every load.
      const repaired = discs.filter((disc) => {
        if (!Array.isArray(disc.subStats)) return false;
        const cleaned = disc.subStats.filter((s: any) => !!s?.type);
        if (cleaned.length === disc.subStats.length) return false;
        disc.subStats = cleaned;
        return true;
      });

      if (repaired.length > 0) {
        // Persisting the repair is best-effort. The in-memory discs are already
        // correct, so a write failure must not take the whole load down with it
        // and leave the user looking at an empty inventory.
        try {
          await Promise.all(
            repaired.map((disc) => this.db.updateDisc(disc.uid, { subStats: disc.subStats }))
          );
        } catch (error) {
          console.error('Failed to persist disc substat repair:', error);
        }
      }

      this.rebuildIndexes(discs);
      this.discsSubject.next(discs);
    } catch (error) {
      console.error('Error loading discs from IndexedDB:', error);
      this.discsSubject.next([]);
    }
  }

  getDiscs(): Disc[] {
    return this.discsSubject.value;
  }

  getDiscById(uid: string): Disc | undefined {
    return this.discsByUid.get(uid);
  }

  async addDisc(disc: Disc): Promise<void> {
    await this.db.addDisc(disc);
    const current = this.discsSubject.value;
    const updated = [...current, disc];
    this.rebuildIndexes(updated);
    this.discsSubject.next(updated);
  }

  /**
   * Save discs from an import file in one batch. A disc you already have is
   * replaced by the file's version; the rest are added. The database write is
   * all-or-nothing, and the inventory is updated (and its subscribers told)
   * once at the end, not once per disc. Throws if the write fails, leaving the
   * inventory unchanged.
   */
  async importDiscs(discs: Disc[]): Promise<void> {
    if (discs.length === 0) {
      return;
    }

    await this.db.putDiscs(discs);

    const byUid = new Map(this.discsSubject.value.map(d => [d.uid, d] as const));
    for (const disc of discs) {
      byUid.set(disc.uid, disc);
    }
    const updated = [...byUid.values()];
    this.rebuildIndexes(updated);
    this.discsSubject.next(updated);
  }

  async updateDisc(uid: string, updates: Partial<Disc>): Promise<void> {
    const current = this.discsSubject.value;
    const index = current.findIndex(d => d.uid === uid);
    if (index !== -1) {
      await this.db.updateDisc(uid, updates);
      current[index] = { ...current[index], ...updates };
      this.rebuildIndexes(current);
      this.discsSubject.next([...current]);
    }
  }

  async deleteDisc(uid: string): Promise<void> {
    await this.db.deleteDisc(uid);
    const current = this.discsSubject.value.filter(d => d.uid !== uid);
    this.rebuildIndexes(current);
    this.discsSubject.next(current);
  }

  // Indexed lookup, O(1)
  getDiscsBySlot(slot: DiscSlot): Disc[] {
    return this.discsBySlot.get(slot) || [];
  }

  // Indexed lookup, O(1)
  getDiscsBySet(setName: string): Disc[] {
    return this.discsBySet.get(setName) || [];
  }

  // Uses the pre-filtered unequipped list
  getUnequippedDiscs(): Disc[] {
    return this.unequippedDiscs;
  }

  /**
   * Unequipped discs above a minimum level.
   * Reduces search space by filtering out low-level discs
   */
  getUnequippedDiscsForOptimization(minLevel: number = 0): Disc[] {
    if (minLevel <= 0) {
      return this.getUnequippedDiscs();
    }
    return this.discsSubject.value.filter(d => !d.equippedBy && d.level >= minLevel);
  }

  getDiscsEquippedBy(agentId: string): Disc[] {
    return this.discsSubject.value.filter(d => d.equippedBy === agentId);
  }

  equipDisc(uid: string, agentId: string): void {
    const disc = this.getDiscById(uid);
    if (disc) {
      // Unequip any disc in the same slot from this agent
      const sameSlotDisc = this.getDiscsEquippedBy(agentId)
        .find(d => d.slot === disc.slot);
      if (sameSlotDisc) {
        this.updateDisc(sameSlotDisc.uid, { equippedBy: undefined });
      }

      // Equip the new disc
      this.updateDisc(uid, { equippedBy: agentId });
    }
  }

  unequipDisc(uid: string): void {
    this.updateDisc(uid, { equippedBy: undefined });
  }

  // Legacy scoring methods removed - now handled by ScoringService

  exportDiscs(): string {
    return JSON.stringify(this.discsSubject.value, null, 2);
  }

  async getAllDiscs(): Promise<Disc[]> {
    return this.discsSubject.value;
  }

  async clearAllDiscs(): Promise<void> {
    // One bulk clear of the discs table, instead of a delete per disc
    await this.db.clearDiscs();
    // Indexes must be cleared too - getDiscById() reads the uid index, so
    // leaving it populated would keep resolving discs that no longer exist.
    this.rebuildIndexes([]);
    this.discsSubject.next([]);
  }
}
