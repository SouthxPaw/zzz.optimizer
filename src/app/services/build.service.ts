import { Injectable, PLATFORM_ID, Inject } from '@angular/core';
import { isPlatformBrowser } from '@angular/common';
import { BehaviorSubject, Observable } from 'rxjs';
import { DbService } from './db.service';
import { StatCalculatorService } from './stat-calculator.service';
import { ScoringService } from './scoring.service';
import { DiscService } from './disc.service';
import { Agent, BaseStats } from '../models/agent.model';
import { WEngine } from '../models/wengine.model';
import { Disc } from '../models/disc.model';

/**
 * Represents a user's built character (agent + equipped gear)
 */
export interface AgentBuild {
  id: string; // Unique build ID
  agentId: string; // Reference to agent from reference data
  name: string; // Agent name (for display)
  element: string; // Agent element (for display)
  specialty: string; // Agent specialty (for display)
  level: number; // Agent level (default 60)
  mindscapeLevel: number; // 0-6
  equippedWEngine?: WEngine;
  wEngineRefinement: number; // 1-5 (number of copies: 1 copy = refinement 1, 5 copies = refinement 5)
  /**
   * Discs equipped in Drive1-6, as full objects for convenience of use.
   *
   * These are NOT the source of truth - DiscService owns the inventory, and
   * these are rehydrated from it on load (see hydrateEquippedDiscs). Only the
   * uids are persisted; see toPersistableBuild. Previously the whole disc was
   * written here, which let the stored copy drift from the inventory and made a
   * build's rating depend on which copy happened to be read.
   */
  equippedDiscs: { [slot: string]: Disc }; // Drive1-6
  /**
   * Persisted form of equippedDiscs: slot -> disc uid. Written on save and
   * resolved back into equippedDiscs on load.
   */
  equippedDiscUids?: { [slot: string]: string };
  enabledDiscs?: { [slot: string]: boolean }; // Track which discs are enabled (default true)
  calculatedStats: BaseStats; // Final calculated stats
  score: number; // Overall build rating
  createdAt: Date;
  updatedAt: Date;
  // Toggle flags for bonus calculations (default true)
  includeWEngineBonuses?: boolean;
  includeMindscapeBonuses?: boolean;
  includePassiveBonuses?: boolean;
  includeSetBonuses?: boolean;
  include4pcBonuses?: boolean;
  // Active upgrade plan (overrides default weight system)
  activeUpgradePlanId?: string; // Reference to UpgradePlan ID
  // User-pinned scoring profile for agents with more than one build type.
  // Undefined = auto-detect from equipped discs (the default).
  preferredBuildType?: string; // 'CRIT' | 'Anomaly'
}

@Injectable({
  providedIn: 'root'
})
export class BuildService {
  private buildsSubject = new BehaviorSubject<AgentBuild[]>([]);
  public builds$: Observable<AgentBuild[]> = this.buildsSubject.asObservable();

  private selectedBuildSubject = new BehaviorSubject<AgentBuild | null>(null);
  public selectedBuild$: Observable<AgentBuild | null> = this.selectedBuildSubject.asObservable();

  constructor(
    private db: DbService,
    private statCalculator: StatCalculatorService,
    private scoringService: ScoringService,
    private discService: DiscService,
    @Inject(PLATFORM_ID) private platformId: Object
  ) {
    this.loadBuilds();

    // The disc inventory loads asynchronously from IndexedDB and changes as the
    // user edits gear, so re-resolve equipped discs whenever it emits. This is
    // what keeps a build's discs identical to the inventory copy rather than a
    // snapshot that can drift. Skips the initial empty emission so builds keep
    // their embedded fallback until real inventory arrives.
    if (isPlatformBrowser(this.platformId)) {
      this.discService.discs$.subscribe(discs => {
        if (discs.length === 0) return;

        const builds = this.buildsSubject.value;
        if (builds.length === 0) return;

        // Only re-emit if a build's discs actually changed. The inventory emits
        // on every disc edit, and re-emitting unconditionally would push a new
        // value through every builds$ subscriber for no reason.
        const changed = builds.filter(build => this.hydrateEquippedDiscs(build));
        if (changed.length === 0) return;

        this.buildsSubject.next([...builds]);

        const selectedId = this.selectedBuildSubject.value?.id;
        if (selectedId && changed.some(b => b.id === selectedId)) {
          const refreshed = builds.find(b => b.id === selectedId);
          if (refreshed) {
            // New reference so OnPush views pick the change up.
            this.selectedBuildSubject.next({ ...refreshed });
          }
        }
      });
    }
  }

  /**
   * Load all user builds from localStorage
   */
  /**
   * Load builds from localStorage. Returns false if they could not be read.
   * On failure the builds already in memory are kept (at startup there are
   * none), so a failed reload never blanks out builds that are on screen.
   */
  async loadBuilds(): Promise<boolean> {
    // Only run in browser
    if (!isPlatformBrowser(this.platformId)) {
      this.buildsSubject.next([]);
      return true;
    }

    try {
      const buildsJson = localStorage.getItem('zzz-optimizer-builds');
      if (buildsJson) {
        const builds = JSON.parse(buildsJson);

        // Migrate old builds to add wEngineRefinement field and toggle flags
        builds.forEach((build: AgentBuild) => {
          if (build.wEngineRefinement === undefined) {
            build.wEngineRefinement = 1; // Default to 1 copy
          }
          // Add toggle flags with default true if not present
          if (build.includeWEngineBonuses === undefined) {
            build.includeWEngineBonuses = true;
          }
          if (build.includeMindscapeBonuses === undefined) {
            build.includeMindscapeBonuses = true;
          }
          if (build.includePassiveBonuses === undefined) {
            build.includePassiveBonuses = true;
          }
          // Initialize enabledDiscs if not present - default all equipped discs to enabled
          if (build.enabledDiscs === undefined) {
            build.enabledDiscs = {};
            if (build.equippedDiscs) {
              Object.keys(build.equippedDiscs).forEach(slot => {
                build.enabledDiscs![slot] = true;
              });
            }
          }

          // Migrate old disc main stat format: "Pen_Ratio" → "PEN_Ratio"
          // This fixes a casing mismatch introduced in earlier versions
          if (build.equippedDiscs) {
            Object.values(build.equippedDiscs).forEach((disc: any) => {
              if (disc?.mainStat?.type === 'Pen_Ratio') {
                disc.mainStat.type = 'PEN_Ratio';
              }
            });
          }

          // Drop substats saved without a stat type. The disc form pads to four
          // rows, and older builds persisted those blanks as { type: '' }. They
          // match no weight table entry, so scoring counted them as wasted stats
          // and the build rating came out lower than the gear deserved.
          if (build.equippedDiscs) {
            Object.values(build.equippedDiscs).forEach((disc: any) => {
              if (Array.isArray(disc?.subStats)) {
                disc.subStats = disc.subStats.filter((s: any) => !!s?.type);
              }
            });
          }

          // Resolve equipped discs from the inventory. Pre-migration builds
          // carry whole disc objects here; those act as the fallback until the
          // inventory has loaded, after which the subscription below re-resolves.
          this.hydrateEquippedDiscs(build);
        });

        // Save migrated builds back to localStorage, in the uid-only form.
        localStorage.setItem(
          'zzz-optimizer-builds',
          JSON.stringify(builds.map((b: AgentBuild) => this.toPersistableBuild(b)))
        );

        this.buildsSubject.next(builds);

        // Re-sync selectedBuild if one is currently selected (e.g. after an Enka import reload)
        const selectedId = this.selectedBuildSubject.value?.id;
        if (selectedId) {
          const refreshed = builds.find((b: AgentBuild) => b.id === selectedId);
          if (refreshed) {
            this.selectedBuildSubject.next(refreshed);
          }
        }
      } else {
        this.buildsSubject.next([]);
      }
    } catch (error) {
      console.error('Error loading builds:', error);
      return false;
    }
    return true;
  }

  /**
   * Save builds to localStorage
   */
  private async saveBuilds(builds: AgentBuild[]) {
    // Only run in browser
    if (!isPlatformBrowser(this.platformId)) {
      return;
    }

    try {
      localStorage.setItem(
        'zzz-optimizer-builds',
        JSON.stringify(builds.map(b => this.toPersistableBuild(b)))
      );
      this.buildsSubject.next(builds);
    } catch (error) {
      console.error('Error saving builds:', error);
      throw error;
    }
  }

  /**
   * Strip the equipped disc objects down to their uids for storage.
   *
   * DiscService owns the disc inventory; persisting whole copies here let the
   * two drift apart, so a build could score against stale disc data. Storing
   * uids keeps a single source of truth.
   */
  private toPersistableBuild(build: AgentBuild): any {
    const { equippedDiscs, ...rest } = build;

    // Keep an embedded copy alongside the uids. The uids are what hydration
    // reads, so the inventory stays the source of truth - but if a disc is
    // missing from it (inventory still loading, or the disc was deleted) this
    // copy keeps the slot populated instead of silently emptying the build.
    const equippedDiscUids: { [slot: string]: string } = {};
    const equippedDiscsFallback: { [slot: string]: Disc } = {};
    Object.entries(equippedDiscs || {}).forEach(([slot, disc]) => {
      if (disc?.uid) {
        equippedDiscUids[slot] = disc.uid;
        equippedDiscsFallback[slot] = disc;
      }
    });

    return { ...rest, equippedDiscUids, equippedDiscs: equippedDiscsFallback };
  }

  /**
   * Resolve a build's persisted disc uids back into full disc objects.
   *
   * Falls back to any disc still embedded in the stored build (pre-migration
   * data, or a disc no longer in the inventory) so an older save, or one whose
   * disc was deleted, still renders instead of silently emptying the slot.
   */
  private hydrateEquippedDiscs(build: any): boolean {
    const embedded: { [slot: string]: Disc } = build.equippedDiscs || {};
    const uids: { [slot: string]: string } = build.equippedDiscUids || {};

    // Pre-migration builds have no uid map - derive it from the embedded discs.
    const slots = new Set([...Object.keys(uids), ...Object.keys(embedded)]);

    const resolved: { [slot: string]: Disc } = {};
    let changed = false;

    slots.forEach(slot => {
      const uid = uids[slot] || embedded[slot]?.uid;
      const fromInventory = uid ? this.discService.getDiscById(uid) : undefined;
      const disc = fromInventory || embedded[slot];
      if (disc) {
        resolved[slot] = disc;
        // Identity comparison is enough: DiscService replaces the object on
        // every edit rather than mutating it in place.
        if (embedded[slot] !== disc) {
          changed = true;
        }
      }
    });

    if (Object.keys(resolved).length !== Object.keys(embedded).length) {
      changed = true;
    }

    build.equippedDiscs = resolved;
    build.equippedDiscUids = Object.fromEntries(
      Object.entries(resolved).map(([slot, disc]) => [slot, disc.uid])
    );

    return changed;
  }

  /**
   * Get all builds
   */
  getBuilds(): AgentBuild[] {
    return this.buildsSubject.value;
  }

  /**
   * Get build by ID
   */
  getBuildById(id: string): AgentBuild | undefined {
    return this.buildsSubject.value.find(b => b.id === id);
  }

  /**
   * Get all builds for a specific agent
   */
  getBuildsByAgentId(agentId: string): AgentBuild[] {
    return this.buildsSubject.value.filter(b => b.agentId === agentId);
  }

  /**
   * Create a new build from a reference agent
   */
  async createBuild(agent: Agent, mindscapeLevel: number = 0): Promise<AgentBuild> {
    const builds = this.buildsSubject.value;

    const newBuild: AgentBuild = {
      id: this.generateId(),
      agentId: agent.id,
      name: agent.name,
      element: agent.element,
      specialty: agent.specialty,
      level: 60,
      mindscapeLevel: mindscapeLevel,
      wEngineRefinement: 1, // Default to 1 copy (refinement 1)
      equippedDiscs: {},
      enabledDiscs: {},
      calculatedStats: { ...agent.lvl60Stats }, // Start with base stats
      score: 0,
      createdAt: new Date(),
      updatedAt: new Date(),
      includeWEngineBonuses: true,
      includeMindscapeBonuses: true,
      includePassiveBonuses: true
    };

    builds.push(newBuild);

    // Recalculate stats to apply passive bonuses, W-Engine bonuses, etc.
    await this.recalculateStats(newBuild);

    await this.saveBuilds(builds);

    return newBuild;
  }

  /**
   * Update a build
   */
  async updateBuild(id: string, updates: Partial<AgentBuild>): Promise<void> {
    const builds = this.buildsSubject.value;
    const index = builds.findIndex(b => b.id === id);

    if (index === -1) {
      throw new Error(`Build ${id} not found`);
    }


    builds[index] = {
      ...builds[index],
      ...updates,
      updatedAt: new Date()
    };


    // Handle explicit undefined for equippedWEngine (to properly remove it)
    if ('equippedWEngine' in updates && updates.equippedWEngine === undefined) {
      delete builds[index].equippedWEngine;
    }

    // Recalculate stats if equipment, refinement, mindscape, or toggle flags changed
    if (updates.equippedWEngine !== undefined ||
        updates.equippedDiscs !== undefined ||
        'equippedWEngine' in updates ||
        updates.wEngineRefinement !== undefined ||
        updates.mindscapeLevel !== undefined ||
        updates.includeWEngineBonuses !== undefined ||
        updates.includeMindscapeBonuses !== undefined ||
        updates.includePassiveBonuses !== undefined ||
        updates.includeSetBonuses !== undefined ||
        updates.include4pcBonuses !== undefined ||
        updates.preferredBuildType !== undefined ||
        'preferredBuildType' in updates ||
        updates.enabledDiscs !== undefined) {
      this.statCalculator.clearCache();
      await this.recalculateStats(builds[index]);
    }

    await this.saveBuilds(builds);


    // Update selected build if it's the one being updated
    if (this.selectedBuildSubject.value?.id === id) {
      this.selectedBuildSubject.next(builds[index]);
    } else {
    }
  }

  /**
   * Recalculate stats for a build based on equipped gear
   */
  private async recalculateStats(build: AgentBuild): Promise<void> {
    // Get the agent reference data
    const agent = await this.db.getAgent(build.agentId);
    if (!agent) {
      console.warn(`Agent ${build.agentId} not found, using cached stats`);
      return;
    }

    // Ensure disc set equipment data is loaded for 4pc effects
    await this.statCalculator.ensureDataLoaded();

    // Calculate final stats using the stat calculator
    build.calculatedStats = this.statCalculator.calculateFinalStats(
      agent,
      build.level,
      build.equippedWEngine || null,
      build.equippedDiscs,
      build.mindscapeLevel,
      build.wEngineRefinement,
      build.includeWEngineBonuses ?? true,
      build.includeMindscapeBonuses ?? true,
      build.includePassiveBonuses ?? true,
      build.enabledDiscs ?? {},
      build.includeSetBonuses ?? true,
      build.include4pcBonuses ?? true
    );


    // Calculate and save build score
    const equippedDiscsArray = Object.values(build.equippedDiscs).filter(d => d !== undefined);
    const scoreResult = this.scoringService.calculateCompositeBuildScore(
      build.agentId,
      build.calculatedStats,
      equippedDiscsArray,
      build.equippedWEngine,
      build.wEngineRefinement || 1,
      build.mindscapeLevel || 0,
      agent.name,
      agent.specialty,
      agent.element,
      build.level,
      // Agent passives (DEF Shred, LacerationBonus, ...) feed damage estimation.
      // Without them the damage component scores off un-buffed numbers.
      agent.scoring,
      undefined, // wengineScoring - W-Engine model carries no scoring data yet
      undefined, // upgradePlan
      build.preferredBuildType
    );
    build.score = scoreResult.score;
  }

  /**
   * Delete a build
   */
  async deleteBuild(id: string): Promise<void> {
    const builds = this.buildsSubject.value.filter(b => b.id !== id);
    await this.saveBuilds(builds);

    // Clear selection if deleted build was selected
    if (this.selectedBuildSubject.value?.id === id) {
      this.selectedBuildSubject.next(null);
    }
  }

  /**
   * Reorder builds based on drag-and-drop
   */
  async reorderBuilds(builds: AgentBuild[]): Promise<void> {
    await this.saveBuilds(builds);
  }

  /**
   * Select a build
   */
  selectBuild(build: AgentBuild | null): void {
    this.selectedBuildSubject.next(build);
  }

  /**
   * Equip W-Engine to a build
   */
  async equipWEngine(buildId: string, wEngine: WEngine): Promise<void> {
    await this.updateBuild(buildId, {
      equippedWEngine: wEngine
    });
  }

  /**
   * Unequip W-Engine from a build
   */
  async unequipWEngine(buildId: string): Promise<void> {
    await this.updateBuild(buildId, {
      equippedWEngine: undefined
    });
  }

  /**
   * Equip disc to a build
   */
  async equipDisc(buildId: string, disc: Disc): Promise<void> {
    const build = this.getBuildById(buildId);
    if (!build) {
      throw new Error(`Build ${buildId} not found`);
    }

    const equippedDiscs = { ...build.equippedDiscs };
    equippedDiscs[disc.slot] = disc;

    // Initialize enabledDiscs if needed and set this disc to enabled
    const enabledDiscs = { ...(build.enabledDiscs || {}) };
    enabledDiscs[disc.slot] = true;

    await this.updateBuild(buildId, {
      equippedDiscs: equippedDiscs,
      enabledDiscs: enabledDiscs
    });
  }

  /**
   * Unequip disc from a build
   */
  async unequipDisc(buildId: string, slot: string): Promise<void> {
    const build = this.getBuildById(buildId);
    if (!build) {
      throw new Error(`Build ${buildId} not found`);
    }

    const equippedDiscs = { ...build.equippedDiscs };
    delete equippedDiscs[slot];

    // Also remove from enabledDiscs
    const enabledDiscs = { ...(build.enabledDiscs || {}) };
    delete enabledDiscs[slot];

    await this.updateBuild(buildId, {
      equippedDiscs: equippedDiscs,
      enabledDiscs: enabledDiscs
    });
  }

  /**
   * Export all user builds as JSON
   */
  exportBuilds(): string {
    return JSON.stringify(this.buildsSubject.value, null, 2);
  }

  /**
   * Import builds from JSON
   */
  async importBuilds(jsonString: string): Promise<number> {
    try {
      const builds: AgentBuild[] = JSON.parse(jsonString);

      if (!Array.isArray(builds)) {
        throw new Error('Invalid builds format');
      }

      await this.saveBuilds(builds);
      return builds.length;
    } catch (error) {
      console.error('Error importing builds:', error);
      throw error;
    }
  }

  /**
   * Clear all builds
   */
  async clearAllBuilds(): Promise<void> {
    await this.saveBuilds([]);
    this.selectedBuildSubject.next(null);
  }

  /**
   * Get all builds (for export)
   */
  async getAllBuilds(): Promise<AgentBuild[]> {
    return this.buildsSubject.value;
  }

  /**
   * Recalculate stats for all builds
   * Useful after reloading reference data to ensure all builds use updated agent base stats
   */
  async recalculateAllBuilds(): Promise<void> {
    const builds = this.buildsSubject.value;
    for (const build of builds) {
      await this.recalculateStats(build);
    }

    await this.saveBuilds(builds);

    // Update selected build if needed
    const selectedId = this.selectedBuildSubject.value?.id;
    if (selectedId) {
      const updatedBuild = builds.find(b => b.id === selectedId);
      if (updatedBuild) {
        this.selectedBuildSubject.next(updatedBuild);
      }
    }

  }

  /**
   * Import a single build
   */
  async importBuild(build: AgentBuild): Promise<void> {
    const builds = [...this.buildsSubject.value];

    // Check if build with this ID already exists
    const existingIndex = builds.findIndex(b => b.id === build.id);
    if (existingIndex >= 0) {
      // Replace existing build
      builds[existingIndex] = build;
    } else {
      // Add new build
      builds.push(build);
    }

    await this.saveBuilds(builds);
  }

  /**
   * Generate unique ID for builds
   */
  private generateId(): string {
    return `build_${Date.now()}_${Math.random().toString(36).substr(2, 9)}`;
  }
}
