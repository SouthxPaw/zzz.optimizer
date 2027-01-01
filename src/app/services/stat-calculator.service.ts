// services/stat-calculator.service.ts
import { Injectable } from '@angular/core';
import { HttpClient } from '@angular/common/http';
import { firstValueFrom } from 'rxjs';
import { Agent, BaseStats, DiscSlot } from '../models/agent.model';
import { Disc } from '../models/disc.model';
import { WEngine, RefinementProperty } from '../models/wengine.model';
// DISC_SETS import removed - now using equipment data from DiscSetDataService
import { DiscSetDataService, DiscSetEquipmentData } from './disc-set-data.service';
import { versionedUrl } from '../utils/versioned-url';

interface MindscapeStatBonus {
  type: string;
  value: number;
  format: string;
  note: string;
}

interface MindscapeData {
  mindscapes: {
    [agentId: string]: {
      comment?: string;
      [level: number]: MindscapeStatBonus[];
    };
  };
}

@Injectable({
  providedIn: 'root'
})
export class StatCalculatorService {
  private statCache = new Map<string, BaseStats>();
  // How much HP/ATK/DEF/AM the last applyPercentageFormula call added from % bonuses,
  // per stats object, so a re-run can back it out instead of counting it as flat
  private percentPortion = new WeakMap<BaseStats, { hp: number; atk: number; def: number; anomalyMastery: number }>();
  private readonly CACHE_SIZE_LIMIT = 10000; // Up from 1000 for 20-30% speedup

  // Mindscape data loaded from mindscape-stats.json (manually curated source of truth)
  private mindscapeData: MindscapeData | null = null;
  private mindscapeDataPromise: Promise<void> | null = null;

  // Disc set data comes from the shared DiscSetDataService
  constructor(
    private discSetDataService: DiscSetDataService,
    private http: HttpClient
  ) {
    // Data loading is handled by shared service
    this.discSetDataService.loadDiscSetData();
    this.mindscapeDataPromise = this.loadMindscapeData();
  }

  /**
   * Load mindscape stat bonuses from the manually-curated JSON file.
   * This is the source of truth for mindscape bonuses used in stat calculations.
   * Returns a promise that can be awaited to ensure data is loaded before use.
   */
  private async loadMindscapeData(): Promise<void> {
    try {
      this.mindscapeData = await firstValueFrom(
        this.http.get<MindscapeData>(versionedUrl('assets/data/mindscape-stats.json'))
      );
    } catch (error) {
      console.error('Failed to load mindscape data:', error);
    }
  }

  /**
   * Ensure disc set equipment data and mindscape data are loaded before calculating stats
   */
  async ensureDataLoaded(): Promise<void> {
    await this.discSetDataService.loadDiscSetData();
    if (this.mindscapeDataPromise) {
      await this.mindscapeDataPromise;
    }
  }

  calculateFinalStats(
    agent: Agent,
    level: number,
    wEngine: WEngine | null,
    discs: { [key in DiscSlot]?: Disc },
    mindscapeLevel: number = 0,
    wEngineRefinement: number = 1,
    includeWEngineBonuses: boolean = true,
    includeMindscapeBonuses: boolean = true,
    includePassiveBonuses: boolean = true,
    enabledDiscs: { [slot: string]: boolean } = {},
    includeSetBonuses: boolean = true,
    include4pcBonuses: boolean = true
  ): BaseStats {

    // Generate cache key (include all bonus flags and enabled discs in cache)
    const enabledDiscsKey = Object.keys(discs).map(slot => `${slot}:${enabledDiscs[slot] ?? true}`).join(',');
    const cacheKey = this.generateCacheKey(agent.id, level, wEngine?.id, discs, mindscapeLevel, wEngineRefinement) + `:${includeWEngineBonuses}:${includeMindscapeBonuses}:${includePassiveBonuses}:${includeSetBonuses}:${include4pcBonuses}:${enabledDiscsKey}`;

    // Check cache
    const cached = this.statCache.get(cacheKey);
    if (cached) {
      return cached;
    }


    // Start with base stats at level 60
    // Initialize percent bonuses and sheerForce to 0 since they may not exist in older data
    const stats: BaseStats = {
      ...agent.lvl60Stats,
      impactpercent: 0,
      flatImpact: 0,  // Flat Impact bonuses from passives
      anomalyMasteryPercent: 0,
      energyRegenPercent: 0,
      sheerForce: 0  // Always reset to 0, will be calculated later
    };


    // Apply W-Engine base stats and substat (always applied if W-Engine equipped)
    // These are part of the in-game character screen stats
    if (wEngine) {
      this.applyWEngineBaseStats(stats, wEngine);
    }

    // Save ATK/HP BEFORE mindscape for Sheer Force calculation
    // Will update these after discs/sets are applied
    let inGameScreenATK = 0;
    let inGameScreenHP = 0;
    const atkBeforeMindscape = stats.atk;
    const hpBeforeMindscape = stats.hp;

    // Apply mindscape stat bonuses (if enabled)
    if (includeMindscapeBonuses && mindscapeLevel > 0) {
      this.applyMindscapeStats(stats, agent, mindscapeLevel);
    } else {
    }

    // Filter out disabled discs
    const enabledDiscsOnly = Object.fromEntries(
      Object.entries(discs).filter(([slot, disc]) => disc && (enabledDiscs[slot] ?? true))
    ) as { [key in DiscSlot]?: Disc };

    // Apply disc main stats (only from enabled discs)
    this.applyDiscMainStats(stats, enabledDiscsOnly);

    // Apply disc substats (only from enabled discs)
    this.applyDiscSubStats(stats, enabledDiscsOnly);

    // Apply set bonuses (this applies percentage bonuses to HP/ATK/DEF, counting only enabled discs)
    // BUT do NOT apply W-Engine refinement bonuses yet - passive conversions shouldn't include them
    if (includeSetBonuses) {
      this.applySetBonuses(stats, enabledDiscsOnly, agent, wEngine, include4pcBonuses);
    } else {
      // Still need to apply the percentage formula even without set bonuses
      this.applyPercentageFormula(stats, agent, wEngine, enabledDiscsOnly);
    }

    // Apply conditional 4pc bonuses AFTER final stats are calculated (so conditions can check final values)
    if (includeSetBonuses && include4pcBonuses) {
      this.applyConditional4pcBonuses(stats, enabledDiscsOnly, agent);
    }

    // NOW save in-game screen stats for Sheer Force
    // Sheer Force should ALWAYS use in-game screen values (no mindscape/passives/refinement)
    // Recalculate stats as if mindscape/passive bonuses were never applied
    if (includeMindscapeBonuses && mindscapeLevel > 0) {
      // Mindscape was applied - need to recalculate without it for Sheer Force
      // Create a temporary stats object without mindscape bonuses
      const tempStats: BaseStats = {
        ...agent.lvl60Stats,
        impactpercent: 0,
        flatImpact: 0,
        anomalyMasteryPercent: 0,
        energyRegenPercent: 0,
        sheerForce: 0
      };

      // Apply W-Engine (always applied for in-game screen stats)
      if (wEngine) {
        this.applyWEngineBaseStats(tempStats, wEngine);
      }

      // Apply discs
      this.applyDiscMainStats(tempStats, enabledDiscsOnly);
      this.applyDiscSubStats(tempStats, enabledDiscsOnly);

      // Apply set bonuses and percentage formula
      if (includeSetBonuses) {
        this.applySetBonuses(tempStats, enabledDiscsOnly, agent, wEngine, include4pcBonuses);
      } else {
        this.applyPercentageFormula(tempStats, agent, wEngine, enabledDiscsOnly);
      }

      inGameScreenATK = tempStats.atk;
      inGameScreenHP = tempStats.hp;
    } else {
      // Mindscape was not applied - current stats are correct (base + W-Engine + discs + sets)
      inGameScreenATK = stats.atk;
      inGameScreenHP = stats.hp;
    }

    // Calculate final energy regen BEFORE passive bonuses (for Energy Regen-based passives like Velina)
    // Energy/sec = Base × (1 + Σ %bonuses/100)
    const finalEnergyRegenBeforePassives = stats.energyRegen * (1 + stats.energyRegenPercent / 100);

    // Save stats BEFORE W-Engine refinement bonuses are applied
    // Passive conversions (e.g., Alice: AM > 140 → +1.6 AP) should use these values
    // This includes: base + W-Engine secondary + discs + mindscape + set bonuses
    // But excludes: W-Engine refinement/effect bonuses
    const statsBeforeRefinement = {
      hp: stats.hp,
      atk: stats.atk,
      def: stats.def,
      impact: stats.impact,
      anomalyMastery: stats.anomalyMastery,
      energyRegen: finalEnergyRegenBeforePassives  // Use final calculated Energy Regen for passive conditions
    };

    // Apply passive scoring bonuses BEFORE refinement bonuses (using pre-refinement stats)
    if (includePassiveBonuses && agent.scoring?.buffs) {
      this.applyPassiveScoringBonuses(stats, agent, statsBeforeRefinement);
    } else {
    }

    // NOW apply W-Engine refinement bonuses (effect bonuses based on specialty)
    // These should NOT be included in passive conversions
    if (wEngine && includeWEngineBonuses && wEngine.specialty === agent.specialty && wEngine.effect.properties) {
      this.applyRefinementBonuses(stats, wEngine.effect.properties, wEngineRefinement);
    }

    // Re-apply percentage formula after passive bonuses and refinement bonuses
    // so passive flatImpact bonuses make it into the final Impact
    if ((includePassiveBonuses && agent.scoring?.buffs) || (wEngine && includeWEngineBonuses && wEngine.specialty === agent.specialty && wEngine.effect.properties)) {
      this.applyPercentageFormula(stats, agent, wEngine, enabledDiscsOnly);
    }

    // Calculate final energy regen using correct formula:
    // Energy/sec = Base × (1 + Σ %bonuses/100)
    const finalEnergyRegen = stats.energyRegen * (1 + stats.energyRegenPercent / 100);

    // Calculate Sheer Force for Rupture agents using IN-GAME SCREEN values
    // Formula: floor(in_game_ATK × 0.3) + floor(in_game_HP × 0.1) + Flat bonuses
    // Use the saved values that match the in-game character screen (base + W-Engine + discs + sets)
    // so Sheer Force matches in-game whatever the mindscape/passive/refinement toggles say
    const roundedInGameATK = Math.round(inGameScreenATK);
    const roundedInGameHP = Math.round(inGameScreenHP);
    const sheerForceFromATK = Math.floor(roundedInGameATK * 0.3);
    const sheerForceFromHP = Math.floor(roundedInGameHP * 0.1);
    const finalSheerForce = sheerForceFromATK + sheerForceFromHP + stats.sheerForce;

    // Round ATK and HP from current stats (for display)
    const roundedATK = Math.round(stats.atk);
    const roundedHP = Math.round(stats.hp);

    // Round all stats to avoid decimals
    const finalStats: BaseStats = {
      hp: roundedHP,
      hppercent: Math.round(stats.hppercent * 10) / 10, // Round to 1 decimal
      atk: roundedATK,
      atkpercent: Math.round(stats.atkpercent * 10) / 10,
      def: Math.round(stats.def),
      defpercent: Math.round(stats.defpercent * 10) / 10,
      impact: Math.round(stats.impact),
      impactpercent: Math.round(stats.impactpercent * 10) / 10,
      flatImpact: Math.round(stats.flatImpact),
      anomalyMastery: Math.round(stats.anomalyMastery),
      anomalyMasteryPercent: Math.round(stats.anomalyMasteryPercent * 10) / 10,
      critRate: Math.round(stats.critRate * 10) / 10,
      critDmg: Math.round(stats.critDmg * 10) / 10,
      anomalyProficiency: Math.round(stats.anomalyProficiency),
      pen: Math.round(stats.pen),
      penRatio: Math.round(stats.penRatio * 10) / 10,
      energyRegen: Math.round(finalEnergyRegen * 10) / 10,
      energyRegenPercent: Math.round(stats.energyRegenPercent * 10) / 10,
      sheerForce: finalSheerForce,
      // Armorer display stats - static, so they pass through untouched by the build
      lacerationDamage: stats.lacerationDamage,
      sharpnessAutoAccumulation: stats.sharpnessAutoAccumulation
    };

    // Store in cache
    this.addToCache(cacheKey, finalStats);

    return finalStats;
  }

  private generateCacheKey(
    agentId: string,
    level: number,
    wEngineId: string | undefined,
    discs: { [key in DiscSlot]?: Disc },
    mindscapeLevel: number,
    wEngineRefinement: number
  ): string {
    // Create a deterministic key from disc UIDs, main stats, and substats
    // All stat fields must be included so cache invalidates when any disc stat is edited
    const discInfo = Object.entries(discs)
      .filter(([_, disc]) => disc !== undefined)
      .map(([slot, disc]) => {
        const subKey = disc!.subStats.map(s => `${s.type}:${s.value}`).join(',');
        return `${slot}:${disc!.uid}:${disc!.mainStat.type}:${disc!.mainStat.value}:${subKey}`;
      })
      .sort()
      .join('|');

    return `${agentId}:${level}:${wEngineId || 'none'}:${mindscapeLevel}:${wEngineRefinement}:${discInfo}`;
  }

  private addToCache(key: string, stats: BaseStats): void {
    // At the limit, evict the oldest 10%
    if (this.statCache.size >= this.CACHE_SIZE_LIMIT) {
      const deleteCount = Math.floor(this.CACHE_SIZE_LIMIT * 0.1);
      const keysToDelete = Array.from(this.statCache.keys()).slice(0, deleteCount);
      keysToDelete.forEach(k => this.statCache.delete(k));
    }
    this.statCache.set(key, stats);
  }

  clearCache(): void {
    this.statCache.clear();
  }

  /**
   * Apply W-Engine base ATK and substat (BaseProperty and RandProperty)
   * These are ALWAYS applied when a W-Engine is equipped (included in in-game stats)
   */
  private applyWEngineBaseStats(stats: BaseStats, wEngine: WEngine): void {
    // Add the BaseProperty to whichever stat it belongs to. Armorer W-Engines
    // (e.g. Crimson Thirst) provide Base DEF, not Base ATK - adding those to ATK
    // both inflates a dead stat and starves the DEF that their Sharp DMG scales off.
    if (wEngine.baseStatType === 'DEF') {
      stats.def += wEngine.baseAtk;
    } else {
      stats.atk += wEngine.baseAtk;
    }

    // Apply W-Engine substat (RandProperty)
    const subStatType = wEngine.subStat.type;
    const subStatValue = wEngine.subStat.value;

    switch(subStatType) {
      case 'ATK%':
        stats.atkpercent += subStatValue;
        break;
      case 'CRIT_Rate':
        stats.critRate += subStatValue;
        break;
      case 'CRIT_DMG':
        stats.critDmg += subStatValue;
        break;
      case 'HP%':
        stats.hppercent += subStatValue;
        break;
      case 'DEF%':
        stats.defpercent += subStatValue;
        break;
      case 'PEN_Ratio':
        stats.penRatio += subStatValue;
        break;
      case 'Energy_Regen':
        // W-Engine Energy Regen is a percentage bonus
        stats.energyRegenPercent += subStatValue;
        break;
      case 'Impact':
        // W-Engine Impact substat is a percentage bonus (e.g., 12% or 18%)
        stats.impactpercent += subStatValue;
        break;
      case 'Anomaly_Proficiency':
        stats.anomalyProficiency += subStatValue;
        break;
      case 'Anomaly_Mastery':
        // W-Engine Anomaly Mastery is a percentage bonus
        stats.anomalyMasteryPercent += subStatValue;
        break;
    }
  }

  /**
   * Apply W-Engine refinement bonuses based on refinement level
   * @param stats The stats object to modify
   * @param properties The refinement properties from the W-Engine
   * @param refinement The refinement level (1-5)
   */
  private applyRefinementBonuses(stats: BaseStats, properties: RefinementProperty[], refinement: number): void {
    const refinementKey = `W${Math.min(Math.max(refinement, 1), 5)}` as 'W1' | 'W2' | 'W3' | 'W4' | 'W5';

    properties.forEach(prop => {
      const value = prop.values[refinementKey];
      const type = prop.type;

      switch(type) {
        case 'ATK%':
          stats.atkpercent += value;
          break;
        case 'HP%':
          stats.hppercent += value;
          break;
        case 'DEF%':
          stats.defpercent += value;
          break;
        case 'CRIT_Rate':
          stats.critRate += value;
          break;
        case 'CRIT_DMG':
          stats.critDmg += value;
          break;
        case 'PEN_Ratio':
          stats.penRatio += value;
          break;
        case 'Energy_Regen':
          // Refinement Energy Regen bonuses are percentage bonuses
          stats.energyRegenPercent += value;
          break;
        case 'Impact':
          // W-Engine passive Impact bonuses are percentage bonuses (e.g., Ice-Jade Teapot stacking buff)
          stats.impactpercent += value;
          break;
        case 'Anomaly_Proficiency':
          stats.anomalyProficiency += value;
          break;
        case 'Anomaly_Mastery':
          // Refinement Anomaly Mastery bonuses are flat values (Format does not include %)
          // The value has already been processed by extractRefinementProperties
          stats.anomalyMastery += value;
          break;
        case 'Sheer_Force':
        case 'Sheer Force':
          // W-Engine passive Sheer Force bonuses are flat values (e.g., Radiowave Journey)
          stats.sheerForce += value;
          break;
      }
    });
  }

  /**
   * Apply passive bonuses from agent's scoring buffs
   * These are bonuses that represent the agent's kit at optimal conditions
   * Supports conditional stat conversion (e.g., Alice: AM > 140 → +1.6 AP, Astra: ATK → +35% ATK)
   * @param statsBeforeRefinement - Stat values before W-Engine refinement bonuses (includes base + secondary stat + discs + set bonuses)
   */
  private applyPassiveScoringBonuses(
    stats: BaseStats,
    agent: Agent,
    statsBeforeRefinement?: { hp: number; atk: number; def: number; impact: number; anomalyMastery: number; energyRegen: number }
  ): void {
    if (!agent.scoring?.buffs) {
      return;
    }

    agent.scoring.buffs.forEach(buff => {
      let value = parseFloat(buff.value);
      const isPercentage = buff.format === '%';

      // Handle conditional stat conversion
      if (buff.condition) {
        // For stats affected by W-Engine refinement bonuses (HP, ATK, DEF, Impact, AM),
        // use values before refinement bonuses to avoid including W-Engine effect stats
        let sourceStat = this.getStatValue(stats, buff.condition.sourceStat);

        if (statsBeforeRefinement) {
          const sourceStatKey = buff.condition.sourceStat;
          if (sourceStatKey === 'hp') sourceStat = statsBeforeRefinement.hp;
          else if (sourceStatKey === 'atk') sourceStat = statsBeforeRefinement.atk;
          else if (sourceStatKey === 'def') sourceStat = statsBeforeRefinement.def;
          else if (sourceStatKey === 'impact') sourceStat = statsBeforeRefinement.impact;
          else if (sourceStatKey === 'anomalyMastery') sourceStat = statsBeforeRefinement.anomalyMastery;
          else if (sourceStatKey === 'energyRegen') sourceStat = statsBeforeRefinement.energyRegen;
        }

        const excess = Math.max(0, sourceStat - buff.condition.threshold);
        value = excess * buff.condition.ratio;

        // Apply cap if specified
        if (buff.condition.cap !== undefined) {
          value = Math.min(value, buff.condition.cap);
        }
      }

      // Map buff types to stat fields
      switch(buff.type) {
        case 'ATKBonus':
          if (isPercentage) {
            stats.atkpercent += value;
          } else {
            stats.atk += value;
          }
          break;
        case 'HPBonus':
          if (isPercentage) {
            stats.hppercent += value;
          } else {
            stats.hp += value;
          }
          break;
        case 'DEFBonus':
          if (isPercentage) {
            stats.defpercent += value;
          } else {
            stats.def += value;
          }
          break;
        case 'CRITRateBonus':
          stats.critRate += value;
          break;
        case 'CRITDMGBonus':
          stats.critDmg += value;
          break;
        case 'PENRatioBonus':
          stats.penRatio += value;
          break;
        case 'AnomalyProficiencyBonus':
        case 'AnomalyProficiency':
          stats.anomalyProficiency += value;
          break;
        case 'AnomalyMasteryBonus':
        case 'AnomalyMastery':
          if (isPercentage) {
            stats.anomalyMasteryPercent += value;
          } else {
            stats.anomalyMastery += value;
          }
          break;
        case 'ImpactBonus':
          if (isPercentage) {
            stats.impactpercent += value;
          } else {
            stats.flatImpact += value;
          }
          break;
        case 'EnergyRegenBonus':
          if (isPercentage) {
            stats.energyRegenPercent += value;
          } else {
            stats.energyRegen += value;
          }
          break;
      }
    });
  }

  /**
   * Helper to get stat value by string key
   */
  private getStatValue(stats: BaseStats, statKey: string): number {
    const statMap: { [key: string]: keyof BaseStats } = {
      'hp': 'hp',
      'atk': 'atk',
      'def': 'def',
      'impact': 'impact',
      'anomalyMastery': 'anomalyMastery',
      'critRate': 'critRate',
      'critDmg': 'critDmg',
      'anomalyProficiency': 'anomalyProficiency',
      'pen': 'pen',
      'penRatio': 'penRatio',
      'energyRegen': 'energyRegen'
    };

    // Every key in statMap points at a required numeric field; the ?? 0 is only
    // to satisfy the optional Armorer display fields now present on BaseStats.
    const mappedKey = statMap[statKey];
    return mappedKey ? stats[mappedKey] ?? 0 : 0;
  }

  /**
   * Apply mindscape stat bonuses based on mindscape level.
   * Reads from mindscape-stats.json (manually curated source of truth)
   * rather than agent.mindscapeEffects (which is populated by fragile regex parsing).
   * Falls back to agent.mindscapeEffects if the JSON file hasn't loaded yet.
   */
  private applyMindscapeStats(stats: BaseStats, agent: Agent, mindscapeLevel: number): void {
    if (mindscapeLevel === 0) {
      return;
    }

    // Preferred path: use manually-curated mindscape-stats.json
    if (this.mindscapeData) {
      const agentMindscapes = this.mindscapeData.mindscapes[agent.id];
      if (!agentMindscapes) {
        return;
      }

      // Apply bonuses from all unlocked mindscape levels (1 through mindscapeLevel)
      for (let level = 1; level <= mindscapeLevel; level++) {
        const bonuses = agentMindscapes[level];
        if (!bonuses) continue;

        bonuses.forEach(bonus => {
          const value = bonus.value;
          const type = bonus.type;
          const isFlat = bonus.format === 'flat';

          switch(type) {
            case 'ATK%':
              stats.atkpercent += value;
              break;
            case 'HP%':
              stats.hppercent += value;
              break;
            case 'DEF%':
              stats.defpercent += value;
              break;
            case 'CRIT_Rate':
              stats.critRate += value;
              break;
            case 'CRIT_DMG':
              stats.critDmg += value;
              break;
            case 'PEN_Ratio':
              stats.penRatio += value;
              break;
            case 'Energy_Regen':
              // format "%" = percentage bonus, format "flat" = flat regen value
              if (isFlat) {
                stats.energyRegen += value;
              } else {
                stats.energyRegenPercent += value;
              }
              break;
            case 'Anomaly_Proficiency':
              stats.anomalyProficiency += value;
              break;
            case 'Anomaly_Mastery':
              stats.anomalyMastery += value;
              break;
            case 'Impact':
              stats.impact += value;
              break;
          }
        });
      }
      return;
    }

    // Fallback: use agent.mindscapeEffects (regex-parsed from agent descriptions)
    // This path is used only if mindscape-stats.json hasn't finished loading yet
    if (!agent.mindscapeEffects) {
      return;
    }

    agent.mindscapeEffects.forEach(mindscape => {
      if (mindscape.level <= mindscapeLevel && mindscape.statBonuses) {
        mindscape.statBonuses.forEach(bonus => {
          if (!bonus.conditional) {
            const value = bonus.value;
            const type = bonus.type;

            switch(type) {
              case 'ATK%':
                stats.atkpercent += value;
                break;
              case 'HP%':
                stats.hppercent += value;
                break;
              case 'DEF%':
                stats.defpercent += value;
                break;
              case 'CRIT_Rate':
                stats.critRate += value;
                break;
              case 'CRIT_DMG':
                stats.critDmg += value;
                break;
              case 'PEN_Ratio':
                stats.penRatio += value;
                break;
              case 'Energy_Regen':
                stats.energyRegenPercent += value;
                break;
              case 'Anomaly_Proficiency':
                stats.anomalyProficiency += value;
                break;
              case 'Anomaly_Mastery':
                stats.anomalyMastery += value;
                break;
              case 'Impact':
                stats.impact += value;
                break;
            }
          }
        });
      }
    });
  }

  private applyDiscMainStats(
    stats: BaseStats,
    discs: { [key in DiscSlot]?: Disc }
  ): void {
    Object.values(discs).forEach(disc => {
      if (!disc) return;

      const mainStat = disc.mainStat;

      switch(mainStat.type) {
        case 'HP':
          stats.hp += mainStat.value;
          break;
        case 'HP%':
          stats.hppercent += mainStat.value;
          break;
        case 'ATK':
          stats.atk += mainStat.value;
          break;
        case 'ATK%':
          stats.atkpercent += mainStat.value;
          break;
        case 'DEF':
          stats.def += mainStat.value;
          break;
        case 'DEF%':
          stats.defpercent += mainStat.value;
          break;
        case 'CRIT_Rate':
          stats.critRate += mainStat.value;
          break;
        case 'CRIT_DMG':
          stats.critDmg += mainStat.value;
          break;
        case 'Anomaly_Proficiency':
          stats.anomalyProficiency += mainStat.value;
          break;
        case 'Anomaly_Mastery':
          // Disc 6 Anomaly Mastery is a percentage bonus (30%)
          stats.anomalyMasteryPercent += mainStat.value;
          break;
        case 'PEN_Ratio':
          stats.penRatio += mainStat.value;
          break;
        case 'Impact':
          // Disc 6 Impact is a percentage bonus (e.g. 18%)
          stats.impactpercent += mainStat.value;
          break;
        case 'Energy_Regen':
          // Disc main stat Energy Regen is a percentage bonus
          stats.energyRegenPercent += mainStat.value;
          break;
        case 'Element_DMG':
          // Element DMG is typically tracked separately per element
          // For now we'll skip it in base stats
          break;
      }
    });
  }

  private applyDiscSubStats(
    stats: BaseStats,
    discs: { [key in DiscSlot]?: Disc }
  ): void {
    Object.values(discs).forEach(disc => {
      if (!disc) return;

      disc.subStats.forEach(subStat => {
        switch(subStat.type) {
          case 'HP':
            stats.hp += subStat.value;
            break;
          case 'HP%':
            stats.hppercent += subStat.value;
            break;
          case 'ATK':
            stats.atk += subStat.value;
            break;
          case 'ATK%':
            stats.atkpercent += subStat.value;
            break;
          case 'DEF':
            stats.def += subStat.value;
            break;
          case 'DEF%':
            stats.defpercent += subStat.value;
            break;
          case 'CRIT_Rate':
            stats.critRate += subStat.value;
            break;
          case 'CRIT_DMG':
            stats.critDmg += subStat.value;
            break;
          case 'Anomaly_Proficiency':
            stats.anomalyProficiency += subStat.value;
            break;
          case 'PEN':
            stats.pen += subStat.value;
            break;
          // Impact and Energy_Regen cannot be disc substats, only main stats (Drive 6)
        }
      });
    });
  }

  private applySetBonuses(
    stats: BaseStats,
    discs: { [key in DiscSlot]?: Disc },
    agent: Agent,
    wEngine: WEngine | null,
    include4pcBonuses: boolean = true
  ): void {
    // Count disc sets
    const setCounts = new Map<string, number>();
    Object.values(discs).forEach(disc => {
      if (!disc) return;
      const count = setCounts.get(disc.set) || 0;
      setCounts.set(disc.set, count + 1);
    });

    // Apply bonuses for sets with 2 or 4 pieces
    setCounts.forEach((count, setName) => {
      const equipmentData = this.discSetDataService.getDiscSet(setName);
      if (!equipmentData) {
        return;
      }

      // Apply 2pc bonus from equipment data (Desc2)
      if (count >= 2 && equipmentData.Desc2) {
        this.parseAndApplyBonus(equipmentData.Desc2, stats);
      }

      // Apply 4pc effect stat bonuses from equipment data (ONLY unconditional ones)
      if (count >= 4 && include4pcBonuses) {
        this.apply4pcEffectBonuses(setName, stats, agent, false); // false = skip conditional bonuses
      }
    });

    // Apply the percentage formula
    this.applyPercentageFormula(stats, agent, wEngine, discs);
  }

  /**
   * Apply percentage-based stats according to ZZZ wiki formula:
   * Final Stat = (Base Value × (1 + Percentage Bonuses %)) + Additive Bonuses
   *
   * Where:
   * - Base Value = Agent base stats + W-Engine base ATK (for ATK only)
   * - Percentage Bonuses = All %HP, %ATK, %DEF from discs, W-Engine, mindscape, set bonuses
   * - Additive Bonuses = Flat HP/ATK/DEF from discs ONLY
   */
  private applyPercentageFormula(
    stats: BaseStats,
    agent: Agent,
    wEngine: WEngine | null,
    discs: { [key in DiscSlot]?: Disc }
  ): void {
    const baseHP = agent.lvl60Stats.hp;
    const baseATK = agent.lvl60Stats.atk;
    const baseDEF = agent.lvl60Stats.def;
    const baseImpact = agent.lvl60Stats.impact;
    const baseAnomalyMastery = agent.lvl60Stats.anomalyMastery;

    // At this point, stats.hp/atk/def contains:
    // - Agent base stats
    // - W-Engine base stat (ATK, or DEF for Armorer W-Engines)
    // - Flat HP/ATK/DEF from discs
    //
    // We need to separate flat disc bonuses and apply the ZZZ formula correctly

    // Calculate flat disc bonuses by subtracting base values
    // The W-Engine base stat is always included when a W-Engine is equipped, and
    // lands on DEF rather than ATK for Armorer W-Engines (see applyWEngineBaseStats)
    const wEngineBase = wEngine?.baseAtk || 0;
    const wEngineBaseIsDef = wEngine?.baseStatType === 'DEF';
    const wEngineBaseATK = wEngineBaseIsDef ? 0 : wEngineBase;
    const wEngineBaseDEF = wEngineBaseIsDef ? wEngineBase : 0;

    // This runs more than once per build (after set bonuses, then again after passives
    // and refinement bonuses). Back out what the previous run added from % bonuses,
    // or the second run would treat it as flat and apply the % on top of it again.
    const prev = this.percentPortion.get(stats) ?? { hp: 0, atk: 0, def: 0, anomalyMastery: 0 };

    const flatHPFromDiscs = stats.hp - prev.hp - baseHP;
    const flatATKFromDiscs = stats.atk - prev.atk - baseATK - wEngineBaseATK;
    const flatDEFFromDiscs = stats.def - prev.def - baseDEF - wEngineBaseDEF;

    // For Anomaly Mastery, flat bonuses come from mindscape effects only
    // (there are no flat Anomaly Mastery substats or W-Engine bonuses)
    const flatAnomalyMasteryBonuses = stats.anomalyMastery - prev.anomalyMastery - baseAnomalyMastery;

    // Apply ZZZ formula: Final = (Base × (1 + %)) + Flat Bonuses
    // Base for HP = Agent base only
    // Base for ATK/DEF = Agent base + W-Engine base (whichever one the W-Engine feeds)

    // Special handling for HP: Some agents (Zhao, Manato) have HP% ascension bonuses
    // For these agents, baseHP already includes the ascension bonus (naked HP for display)
    // But HP% bonuses must be calculated from the PRE-ASCENSION base
    // Formula: nakedHP + (preAscensionBase × HP%) + flatHP
    const hpPercentBase = agent.hasHPAscension && agent.hpAscensionPercent
      // baseHP is the naked HP (with ascension included); HP% scales off the pre-ascension base
      ? baseHP / (1 + agent.hpAscensionPercent / 100)
      : baseHP;
    const hpFromPercent = hpPercentBase * (stats.hppercent / 100);
    const atkFromPercent = (baseATK + wEngineBaseATK) * (stats.atkpercent / 100);
    const defFromPercent = (baseDEF + wEngineBaseDEF) * (stats.defpercent / 100);
    // Anomaly Mastery: Final = Base × (1 + AM%) + Flat Bonuses
    // Percentage sources: Disc 6 main stat (30%), Set bonuses (e.g., Phaethon 2pc 8%)
    // Flat sources: Mindscape effects
    const amFromPercent = baseAnomalyMastery * (stats.anomalyMasteryPercent / 100);

    stats.hp = baseHP + hpFromPercent + flatHPFromDiscs;
    stats.atk = baseATK + wEngineBaseATK + atkFromPercent + flatATKFromDiscs;
    stats.def = baseDEF + wEngineBaseDEF + defFromPercent + flatDEFFromDiscs;
    stats.anomalyMastery = baseAnomalyMastery + amFromPercent + flatAnomalyMasteryBonuses;

    this.percentPortion.set(stats, { hp: hpFromPercent, atk: atkFromPercent, def: defFromPercent, anomalyMastery: amFromPercent });

    // Apply Impact percentage formula:
    // Final = Base × (1 + Impact%) + Flat Bonuses
    // Percentage sources: Disc 6 main stat (18%), W-Engine substat (12-18%), Set bonuses (e.g., Shockstar Disco 2pc 6%)
    // Flat sources: Passive effects (Nangong Yu, Dialyn, Zhu Yuan)
    stats.impact = Math.round(baseImpact * (1 + stats.impactpercent / 100) + stats.flatImpact);
  }

  /**
   * Apply 4pc effect stat bonuses from equipment data
   * @param setName - Name of the disc set
   * @param stats - Current stats object
   * @param agent - Agent info for specialty checks
   * @param includeConditional - If false, only apply unconditional bonuses
   */
  private apply4pcEffectBonuses(setName: string, stats: BaseStats, agent: Agent, includeConditional: boolean = true): void {
    const equipmentData = this.discSetDataService.getDiscSet(setName);
    if (!equipmentData) {
      return;
    }
    if (!equipmentData['4pcEffect']) {
      return;
    }

    const effect = equipmentData['4pcEffect'];

    // Handle simple format (object with Properties array)
    if (!Array.isArray(effect)) {
      this.applyPropertiesArray(effect.Properties, stats);
    }
    // Handle conditional format (array of effect objects)
    else {
      effect.forEach((effectPart) => {
        // Skip conditional bonuses if includeConditional is false
        if (effectPart.Condition && !includeConditional) {
          return;
        }

        // Only apply if condition is met or no condition exists
        if (!effectPart.Condition || this.evaluateCondition(effectPart.Condition, stats, agent)) {
          this.applyPropertiesArray(effectPart.Properties, stats);
        }
      });
    }
  }

  /**
   * Apply conditional 4pc bonuses AFTER final stats are calculated
   * so conditionals see final stat values, with percentage bonuses applied.
   */
  private applyConditional4pcBonuses(
    stats: BaseStats,
    discs: { [key in DiscSlot]?: Disc },
    agent: Agent
  ): void {
    // Count disc sets
    const setCounts = new Map<string, number>();
    Object.values(discs).forEach(disc => {
      if (!disc) return;
      const count = setCounts.get(disc.set) || 0;
      setCounts.set(disc.set, count + 1);
    });

    // Apply ONLY conditional 4pc bonuses
    setCounts.forEach((count, setName) => {
      if (count >= 4) {
        const equipmentData = this.discSetDataService.getDiscSet(setName);
        if (!equipmentData || !equipmentData['4pcEffect']) {
          return;
        }

        const effect = equipmentData['4pcEffect'];

        // Only process if it's an array (conditional format)
        if (Array.isArray(effect)) {
          effect.forEach((effectPart) => {
            // Only apply conditional bonuses
            if (effectPart.Condition && this.evaluateCondition(effectPart.Condition, stats, agent)) {
              this.applyPropertiesArray(effectPart.Properties, stats);
            }
          });
        }
      }
    });
  }

  /**
   * Evaluate if a condition is met based on current stats
   */
  private evaluateCondition(
    condition: { Type: string; Stat?: string; Operator?: string; Value: number | string },
    stats: BaseStats,
    agent: Agent
  ): boolean {
    // Handle Specialty condition (e.g., White Water Ballad - Attack specialty)
    if (condition.Type === 'Specialty') {
      return agent.specialty === condition.Value;
    }

    // Handle Element condition (e.g., Sky Ablaze - Ether element)
    if (condition.Type === 'Element') {
      return agent.element === condition.Value;
    }

    // Handle StatThreshold condition (e.g., King of the Summit - CRIT_RATE >= 50)
    if (condition.Type === 'StatThreshold' && condition.Stat && condition.Operator) {
      // Map condition stat names to BaseStats properties
      const statMapping: { [key: string]: keyof BaseStats } = {
        'Anomaly_Mastery': 'anomalyMastery',
        'Anomaly_Proficiency': 'anomalyProficiency',
        'CRIT_Rate': 'critRate',
        'CRIT_RATE': 'critRate',
        'CRIT_DMG': 'critDmg',
        'ATK': 'atk',
        'ATK%': 'atkpercent',
        'HP': 'hp',
        'HP%': 'hppercent',
        'DEF': 'def',
        'DEF%': 'defpercent',
        'Impact': 'impact',
        'PEN': 'pen',
        'PEN_Ratio': 'penRatio',
        'Energy_Regen': 'energyRegen'
      };

      const statKey = statMapping[condition.Stat];
      if (!statKey) {
        console.warn(`Unknown stat in condition: ${condition.Stat}`);
        return false;
      }

      const currentValue = stats[statKey] as number;
      const thresholdValue = condition.Value as number;

      switch (condition.Operator) {
        case '>=':
          return currentValue >= thresholdValue;
        case '>':
          return currentValue > thresholdValue;
        case '<=':
          return currentValue <= thresholdValue;
        case '<':
          return currentValue < thresholdValue;
        case '==':
          return currentValue === thresholdValue;
        default:
          console.warn(`Unknown operator in condition: ${condition.Operator}`);
          return false;
      }
    }

    console.warn(`Unknown condition type: ${condition.Type}`);
    return false;
  }

  /**
   * Apply an array of property bonuses to stats
   */
  private applyPropertiesArray(
    properties: Array<{ Name: string; Name2: string; Format: string; Value: number }>,
    stats: BaseStats
  ): void {
    properties.forEach(prop => {
      const statType = prop.Name;
      // Value is stored as integer (e.g., 2800 = 28%, 36 = 36 flat)
      const value = prop.Format.includes('%') ? prop.Value / 100 : prop.Value;

      switch (statType) {
        case 'ATK%':
          stats.atkpercent += value;
          break;
        case 'HP%':
          stats.hppercent += value;
          break;
        case 'DEF%':
          stats.defpercent += value;
          break;
        case 'CRIT_Rate':
        case 'CRIT_RATE':
          stats.critRate += value;
          break;
        case 'CRIT_DMG':
          stats.critDmg += value;
          break;
        case 'PEN_Ratio':
          stats.penRatio += value;
          break;
        case 'Energy_Regen':
          // Set bonus Energy Regen is a percentage bonus
          stats.energyRegenPercent += value;
          break;
        case 'Impact':
          // Set bonus Impact is a percentage bonus (e.g., Shockstar Disco 2pc +6%)
          stats.impactpercent += value;
          break;
        case 'Anomaly_Proficiency':
          stats.anomalyProficiency += value;
          break;
        case 'Anomaly_Mastery':
          // Anomaly Mastery from 4pc effects is percentage-based
          stats.anomalyMasteryPercent += value;
          break;
        case 'ATK':
          stats.atk += value;
          break;
        case 'HP':
          stats.hp += value;
          break;
        case 'DEF':
          stats.def += value;
          break;
        case 'PEN':
          stats.pen += value;
          break;
      }
    });
  }

  /**
   * Parse bonus description and apply stat changes
   */
  private parseAndApplyBonus(description: string, stats: BaseStats): void {
    // Match patterns like "ATK +10%" or "CRIT Rate +8%" or "Anomaly Mastery +8%"
    const percentMatch = description.match(/(ATK|HP|DEF|CRIT Rate|CRIT DMG|PEN Ratio|Energy Regen|Impact|Anomaly Mastery)\s*\+\s*(\d+(?:\.\d+)?)%/i);
    // Match flat stat patterns like "Anomaly Proficiency +30"
    const flatMatch = description.match(/(Anomaly Proficiency)\s*\+\s*(\d+)/i);

    if (percentMatch) {
      const [, stat, value] = percentMatch;
      const numValue = parseFloat(value);

      switch (stat.toUpperCase()) {
        case 'ATK':
          stats.atkpercent += numValue;
          break;
        case 'HP':
          stats.hppercent += numValue;
          break;
        case 'DEF':
          stats.defpercent += numValue;
          break;
        case 'CRIT RATE':
          stats.critRate += numValue;
          break;
        case 'CRIT DMG':
          stats.critDmg += numValue;
          break;
        case 'PEN RATIO':
          stats.penRatio += numValue;
          break;
        case 'ENERGY REGEN':
          // Parsed Energy Regen from descriptions is a percentage bonus
          stats.energyRegenPercent += numValue;
          break;
        case 'IMPACT':
          // Impact from set bonuses is percentage-based
          stats.impactpercent += numValue;
          break;
        case 'ANOMALY MASTERY':
          // Anomaly Mastery from set bonuses is percentage-based
          stats.anomalyMasteryPercent += numValue;
          break;
      }
    } else if (flatMatch) {
      const [, stat, value] = flatMatch;
      const numValue = parseInt(value);

      if (stat.includes('Proficiency')) {
        stats.anomalyProficiency += numValue;
      }
    }
  }

  getSetBonuses(discs: { [key in DiscSlot]?: Disc }): string[] {
    const setCounts = new Map<string, number>();
    Object.values(discs).forEach(disc => {
      if (!disc) return;
      const count = setCounts.get(disc.set) || 0;
      setCounts.set(disc.set, count + 1);
    });

    const activeBonuses: string[] = [];
    setCounts.forEach((count, setName) => {
      const equipmentData = this.discSetDataService.getDiscSet(setName);
      if (!equipmentData) return;

      // Only show 2pc bonuses here (4pc bonuses are handled by get4pcEffectBonuses)
      if (count >= 2 && equipmentData.Desc2) {
        activeBonuses.push(`${setName} (2pc): ${equipmentData.Desc2}`);
      }
    });

    return activeBonuses;
  }

  /**
   * Get active 4pc effect stat bonuses for UI display
   * Returns formatted strings similar to 2pc bonuses
   * Only includes conditional bonuses when conditions are met
   */
  get4pcEffectBonuses(
    discs: { [key in DiscSlot]?: Disc },
    agent: Agent,
    wEngine: WEngine | null,
    mindscapeLevel: number = 0,
    wEngineRefinement: number = 1
  ): string[] {
    const setCounts = new Map<string, number>();
    Object.values(discs).forEach(disc => {
      if (!disc) return;
      const count = setCounts.get(disc.set) || 0;
      setCounts.set(disc.set, count + 1);
    });

    // Calculate current stats to check conditions
    const currentStats = this.calculateFinalStats(agent, 60, wEngine, discs, mindscapeLevel, wEngineRefinement);

    const active4pcBonuses: string[] = [];

    setCounts.forEach((count, setName) => {
      if (count >= 4) {
        const equipmentData = this.discSetDataService.getDiscSet(setName);
        if (equipmentData && equipmentData['4pcEffect']) {
          const effect = equipmentData['4pcEffect'];
          // Use a map to consolidate duplicate stats
          const statMap = new Map<string, number>();

          // Handle simple format (unconditional)
          if (!Array.isArray(effect)) {
            effect.Properties.forEach(prop => {
              // Use the Format field to determine if this is a percentage stat
              // Format contains '%' for percentage stats (e.g., "2800" with Format "%" → 28%)
              const isPercentage = prop.Format && prop.Format.includes('%');
              const value = isPercentage ? prop.Value / 100 : prop.Value;
              const formattedStatName = prop.Name2.replace(/_/g, ' ');

              // Add to existing value if stat already exists
              const existing = statMap.get(formattedStatName) || 0;
              statMap.set(formattedStatName, existing + value);
            });
          }
          // Handle conditional format
          else {
            effect.forEach(effectPart => {
              // Only include stats if there's no condition OR condition is met
              if (!effectPart.Condition || this.evaluateCondition(effectPart.Condition, currentStats, agent)) {
                effectPart.Properties.forEach(prop => {
                  // Use the Format field to determine if this is a percentage stat
                  // Format contains '%' for percentage stats (e.g., "2800" with Format "%" → 28%)
                  const isPercentage = prop.Format && prop.Format.includes('%');
                  const value = isPercentage ? prop.Value / 100 : prop.Value;
                  const formattedStatName = prop.Name2.replace(/_/g, ' ');

                  // Add to existing value if stat already exists
                  const existing = statMap.get(formattedStatName) || 0;
                  statMap.set(formattedStatName, existing + value);
                });
              }
            });
          }

          // Convert map to display strings
          const statParts: string[] = [];
          statMap.forEach((value, statName) => {
            // Assume percentage if the stat name contains these keywords or value is small
            const isPercentStat = statName.includes('RATE') || statName.includes('DMG') || statName.includes('%') || value < 100;
            const formattedValue = isPercentStat ? `${value}%` : `${value}`;
            statParts.push(`${statName}: +${formattedValue}`);
          });

          if (statParts.length > 0) {
            active4pcBonuses.push(`${setName} (4pc): ${statParts.join(', ')}`);
          }
        }
      }
    });

    return active4pcBonuses;
  }

}
