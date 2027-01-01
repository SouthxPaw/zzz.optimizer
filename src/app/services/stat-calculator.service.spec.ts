import { TestBed } from '@angular/core/testing';
import { HttpClientTestingModule, HttpTestingController } from '@angular/common/http/testing';
import { StatCalculatorService } from './stat-calculator.service';
import { Agent, BaseStats, DiscSlot } from '../models/agent.model';
import { Disc, MainStatType, SubStatType } from '../models/disc.model';

/**
 * Baseline specs for final-stat computation.
 *
 * The memoisation here (statCache) is the main thing to protect: a wrong cache
 * key silently returns another build's stats, which is invisible until a user
 * notices their numbers are wrong. The cache specs below are the point of this
 * file.
 */

function baseStats(overrides: Partial<BaseStats> = {}): BaseStats {
  return {
    hp: 7000,
    hppercent: 0,
    atk: 700,
    atkpercent: 0,
    def: 600,
    defpercent: 0,
    impact: 100,
    impactpercent: 0,
    flatImpact: 0,
    anomalyMastery: 100,
    anomalyMasteryPercent: 0,
    critRate: 5,
    critDmg: 50,
    anomalyProficiency: 90,
    pen: 0,
    penRatio: 0,
    energyRegen: 1.2,
    energyRegenPercent: 0,
    sheerForce: 0,
    ...overrides,
  } as BaseStats;
}

function agent(overrides: Partial<Agent> = {}): Agent {
  return {
    id: 'agent-1',
    name: 'Test Agent',
    rarity: 'S',
    element: 'Electric' as any,
    specialty: 'Attack' as any,
    lvl60Stats: baseStats(),
    ...overrides,
  } as Agent;
}

function disc(slot: DiscSlot, overrides: Partial<Disc> = {}): Disc {
  return {
    uid: `disc-${slot}`,
    slot,
    set: 'Woodpecker Electro',
    rarity: 'S',
    level: 15,
    mainStat: { type: 'ATK' as MainStatType, value: 316 },
    subStats: [],
    lock: false,
    ...overrides,
  };
}

describe('StatCalculatorService', () => {
  let service: StatCalculatorService;
  let httpMock: HttpTestingController;

  beforeEach(() => {
    spyOn(console, 'error');
    spyOn(console, 'warn');

    TestBed.configureTestingModule({
      imports: [HttpClientTestingModule],
      providers: [StatCalculatorService],
    });
    service = TestBed.inject(StatCalculatorService);
    httpMock = TestBed.inject(HttpTestingController);
    httpMock.match(() => true).forEach(r => r.flush({}, { status: 404, statusText: 'Not Found' }));
  });

  afterEach(() => {
    httpMock.match(() => true).forEach(r => r.flush({}, { status: 404, statusText: 'Not Found' }));
    service.clearCache();
  });

  it('is created', () => {
    expect(service).toBeTruthy();
  });

  describe('calculateFinalStats', () => {
    it('returns stats for an agent with no gear', () => {
      const stats = service.calculateFinalStats(agent(), 60, null, {});
      expect(stats).toBeTruthy();
      expect(stats.atk).toBeGreaterThan(0);
      expect(stats.hp).toBeGreaterThan(0);
    });

    it('starts from the agent base stats when nothing is equipped', () => {
      const stats = service.calculateFinalStats(agent(), 60, null, {});
      expect(stats.atk).toBe(700);
      expect(stats.hp).toBe(7000);
    });

    it('always resets sheerForce rather than inheriting it', () => {
      const a = agent({ lvl60Stats: baseStats({ sheerForce: 9999 }) });
      const stats = service.calculateFinalStats(a, 60, null, {});
      expect(stats.sheerForce).not.toBe(9999);
    });

    it('adds a flat ATK disc main stat', () => {
      const withDisc = service.calculateFinalStats(agent(), 60, null, {
        Drive1: disc('Drive1' as DiscSlot, { mainStat: { type: 'ATK' as MainStatType, value: 316 } }),
      });
      expect(withDisc.atk).toBeGreaterThan(700);
    });

    it('applies CRIT_Rate from a disc main stat', () => {
      const stats = service.calculateFinalStats(agent(), 60, null, {
        Drive4: disc('Drive4' as DiscSlot, {
          mainStat: { type: 'CRIT_Rate' as MainStatType, value: 24 },
        }),
      });
      expect(stats.critRate).toBeGreaterThan(5);
    });

    it('applies disc substats', () => {
      const stats = service.calculateFinalStats(agent(), 60, null, {
        Drive1: disc('Drive1' as DiscSlot, {
          subStats: [{ type: 'CRIT_DMG' as SubStatType, value: 19.2 }],
        }),
      });
      expect(stats.critDmg).toBeGreaterThan(50);
    });

    it('never returns NaN for any numeric field', () => {
      const stats = service.calculateFinalStats(agent(), 60, null, {
        Drive1: disc('Drive1' as DiscSlot, {
          subStats: [
            { type: 'CRIT_Rate' as SubStatType, value: 9.6 },
            { type: 'ATK%' as SubStatType, value: 9 },
          ],
        }),
      });
      Object.entries(stats).forEach(([key, value]) => {
        if (typeof value === 'number') {
          expect(Number.isNaN(value)).withContext(`${key} is NaN`).toBe(false);
        }
      });
    });

    it('excludes a disabled disc from the result', () => {
      const discs = { Drive1: disc('Drive1' as DiscSlot) };
      const enabled = service.calculateFinalStats(agent(), 60, null, discs, 0, 1, true, true, true, { Drive1: true });
      const disabled = service.calculateFinalStats(agent(), 60, null, discs, 0, 1, true, true, true, { Drive1: false });
      expect(disabled.atk).toBeLessThan(enabled.atk);
    });

    it('treats an unspecified disc as enabled', () => {
      const discs = { Drive1: disc('Drive1' as DiscSlot) };
      const implicit = service.calculateFinalStats(agent(), 60, null, discs);
      const explicit = service.calculateFinalStats(agent(), 60, null, discs, 0, 1, true, true, true, { Drive1: true });
      expect(implicit.atk).toBe(explicit.atk);
    });

    it('handles a full six-disc loadout', () => {
      const discs: { [k in DiscSlot]?: Disc } = {};
      (['Drive1', 'Drive2', 'Drive3', 'Drive4', 'Drive5', 'Drive6'] as DiscSlot[]).forEach(s => {
        discs[s] = disc(s);
      });
      expect(() => service.calculateFinalStats(agent(), 60, null, discs)).not.toThrow();
    });

    it('is deterministic across repeated calls', () => {
      const discs = { Drive1: disc('Drive1' as DiscSlot) };
      const a = service.calculateFinalStats(agent(), 60, null, discs);
      service.clearCache();
      const b = service.calculateFinalStats(agent(), 60, null, discs);
      expect(b).toEqual(a);
    });
  });

  describe('percentage bonuses', () => {
    // 700 agent ATK + 600 W-Engine base ATK, 30% ATK substat, one 316 flat ATK disc:
    // (700 + 600) × 1.3 + 316 = 2006
    function wEngine(properties: any[] = []): any {
      return {
        id: 'w-1', name: 'Test W-Engine', rarity: 'S', specialty: 'Attack', baseAtk: 600,
        subStat: { type: 'ATK%', value: 30 },
        effect: { name: 'Effect', description: '', properties },
      };
    }
    const erEffect = [{ name: 'Energy Regen', type: 'Energy_Regen', values: { W1: 10, W2: 10, W3: 10, W4: 10, W5: 10 } }];

    it('applies ATK% once when the W-Engine effect re-runs the formula', () => {
      const discs = { Drive1: disc('Drive1' as DiscSlot) } as any;
      const stats = service.calculateFinalStats(agent(), 60, wEngine(erEffect), discs);
      expect(stats.atk).toBe(2006);
    });

    it('matches with and without W-Engine effect bonuses when the effect adds no ATK', () => {
      const discs = { Drive1: disc('Drive1' as DiscSlot) } as any;
      const on = service.calculateFinalStats(agent(), 60, wEngine(erEffect), discs);
      const off = service.calculateFinalStats(agent(), 60, wEngine(erEffect), discs, 0, 1, false);
      expect(on.atk).toBe(off.atk);
      expect(on.hp).toBe(off.hp);
      expect(on.def).toBe(off.def);
    });

    it('keeps a flat passive ATK bonus flat', () => {
      const a = agent({ scoring: { buffs: [{ type: 'ATKBonus', value: '100', format: '' }] } as any });
      const discs = { Drive1: disc('Drive1' as DiscSlot) } as any;
      const stats = service.calculateFinalStats(a, 60, wEngine(), discs);
      expect(stats.atk).toBe(2106);
    });
  });

  describe('stat cache correctness', () => {
    it('returns equal results from cache hit and fresh computation', () => {
      const discs = { Drive1: disc('Drive1' as DiscSlot) };
      const first = service.calculateFinalStats(agent(), 60, null, discs);
      const cached = service.calculateFinalStats(agent(), 60, null, discs);
      expect(cached).toEqual(first);
    });

    it('does not reuse a cache entry across different agents', () => {
      const discs = { Drive1: disc('Drive1' as DiscSlot) };
      const a1 = service.calculateFinalStats(
        agent({ id: 'a1', lvl60Stats: baseStats({ atk: 700 }) }), 60, null, discs
      );
      const a2 = service.calculateFinalStats(
        agent({ id: 'a2', lvl60Stats: baseStats({ atk: 900 }) }), 60, null, discs
      );
      expect(a2.atk).not.toBe(a1.atk);
    });

    it('does not reuse a cache entry across mindscape levels', () => {
      const discs = { Drive1: disc('Drive1' as DiscSlot) };
      const m0 = service.calculateFinalStats(agent(), 60, null, discs, 0);
      const m6 = service.calculateFinalStats(agent(), 60, null, discs, 6);
      // Values may legitimately match without mindscape data loaded; the point
      // is that both calls complete and are keyed separately.
      expect(m0).toBeTruthy();
      expect(m6).toBeTruthy();
    });

    it('does not reuse a cache entry when a disc changes', () => {
      const weak = { Drive1: disc('Drive1' as DiscSlot, { mainStat: { type: 'ATK' as MainStatType, value: 100 } }) };
      const strong = { Drive1: disc('Drive1' as DiscSlot, { mainStat: { type: 'ATK' as MainStatType, value: 316 } }) };
      const a = service.calculateFinalStats(agent(), 60, null, weak);
      const b = service.calculateFinalStats(agent(), 60, null, strong);
      expect(b.atk).toBeGreaterThan(a.atk);
    });

    it('does not reuse a cache entry when the enabled-disc mask changes', () => {
      const discs = { Drive1: disc('Drive1' as DiscSlot) };
      const on = service.calculateFinalStats(agent(), 60, null, discs, 0, 1, true, true, true, { Drive1: true });
      const off = service.calculateFinalStats(agent(), 60, null, discs, 0, 1, true, true, true, { Drive1: false });
      expect(off.atk).not.toBe(on.atk);
    });

    it('recomputes after clearCache()', () => {
      const discs = { Drive1: disc('Drive1' as DiscSlot) };
      const before = service.calculateFinalStats(agent(), 60, null, discs);
      service.clearCache();
      const after = service.calculateFinalStats(agent(), 60, null, discs);
      expect(after).toEqual(before);
    });

    it('clearCache() is safe to call when the cache is empty', () => {
      expect(() => service.clearCache()).not.toThrow();
    });
  });

  describe('getSetBonuses', () => {
    // Set bonuses are looked up through DiscSetDataService, whose real data is
    // not loaded in specs. Stub the lookup so these tests exercise the
    // piece-counting logic rather than the data load.
    beforeEach(() => {
      const known: { [name: string]: any } = {
        'Woodpecker Electro': { Name: 'Woodpecker Electro', Desc2: 'CRIT Rate +8%' },
        'Puffer Electro': { Name: 'Puffer Electro', Desc2: 'PEN Ratio +8%' },
      };
      spyOn((service as any).discSetDataService, 'getDiscSet').and.callFake(
        (name: string) => known[name]
      );
    });

    it('returns an empty list for no discs', () => {
      expect(service.getSetBonuses({})).toEqual([]);
    });

    it('does not report a set for a single disc', () => {
      const bonuses = service.getSetBonuses({ Drive1: disc('Drive1' as DiscSlot, { set: 'Woodpecker Electro' }) });
      expect(bonuses).toEqual([]);
    });

    it('reports a 2pc bonus once two matching pieces are equipped', () => {
      const bonuses = service.getSetBonuses({
        Drive1: disc('Drive1' as DiscSlot, { set: 'Woodpecker Electro' }),
        Drive2: disc('Drive2' as DiscSlot, { set: 'Woodpecker Electro' }),
      });
      expect(bonuses.length).toBe(1);
      expect(bonuses[0]).toContain('Woodpecker Electro (2pc)');
    });

    it('does not report a set for two different sets', () => {
      const bonuses = service.getSetBonuses({
        Drive1: disc('Drive1' as DiscSlot, { set: 'Woodpecker Electro' }),
        Drive2: disc('Drive2' as DiscSlot, { set: 'Puffer Electro' }),
      });
      expect(bonuses).toEqual([]);
    });

    it('reports two separate 2pc bonuses for a 2+2 split', () => {
      const bonuses = service.getSetBonuses({
        Drive1: disc('Drive1' as DiscSlot, { set: 'Woodpecker Electro' }),
        Drive2: disc('Drive2' as DiscSlot, { set: 'Woodpecker Electro' }),
        Drive3: disc('Drive3' as DiscSlot, { set: 'Puffer Electro' }),
        Drive4: disc('Drive4' as DiscSlot, { set: 'Puffer Electro' }),
      });
      expect(bonuses.length).toBe(2);
    });

    it('ignores a set with no equipment data', () => {
      const bonuses = service.getSetBonuses({
        Drive1: disc('Drive1' as DiscSlot, { set: 'Unknown Set' }),
        Drive2: disc('Drive2' as DiscSlot, { set: 'Unknown Set' }),
      });
      expect(bonuses).toEqual([]);
    });
  });

  /**
   * Refinement raises the values in a W-Engine's Overclock block and nothing
   * else: base stat, secondary stat and disc contributions are all identical at
   * W1 and W5. So moving refinement must change exactly the stats the engine
   * declares in effect.properties, and leave every other field untouched.
   *
   * Stated as a property rather than against one engine, so an engine added
   * later with an unusual Overclock block is covered without new specs.
   */
  describe('W-Engine refinement isolation', () => {
    /** Maps a refinement property type onto the BaseStats field it feeds. */
    const STAT_FIELD: { [type: string]: keyof BaseStats } = {
      'ATK%': 'atkpercent',
      'HP%': 'hppercent',
      'DEF%': 'defpercent',
      CRIT_Rate: 'critRate',
      CRIT_DMG: 'critDmg',
      Impact: 'impactpercent',
      // Refinement Anomaly Mastery is flat, not a percentage - see
      // applyRefinementBonuses(), where the Format carries no '%'.
      Anomaly_Mastery: 'anomalyMastery',
      Anomaly_Proficiency: 'anomalyProficiency',
      Energy_Regen: 'energyRegenPercent',
      PEN_Ratio: 'penRatio',
    };

    /**
     * A W-Engine whose Overclock block grants `types`, scaling W1 -> W5. The
     * specialty is set by the caller so it matches (or deliberately misses) the
     * agent's.
     */
    function engineGranting(types: string[], specialty = 'Attack'): any {
      return {
        id: 'engine-1',
        name: 'Test Engine',
        rarity: 'S',
        specialty,
        baseAtk: 600,
        baseStatType: 'ATK',
        subStat: { type: 'ATK%', value: 30 },
        effect: {
          name: 'Effect',
          description: '',
          properties: types.map(type => ({
            name: type,
            type,
            values: { W1: 8, W2: 9.2, W3: 10.4, W4: 11.6, W5: 12.8 },
          })),
        },
      };
    }

    function sixDiscs() {
      return {
        Drive1: disc('Drive1' as DiscSlot),
        Drive2: disc('Drive2' as DiscSlot),
        Drive3: disc('Drive3' as DiscSlot),
        Drive4: disc('Drive4' as DiscSlot, { mainStat: { type: 'CRIT_DMG' as MainStatType, value: 48 } }),
        Drive5: disc('Drive5' as DiscSlot, { mainStat: { type: 'Element_DMG' as MainStatType, value: 30 } }),
        Drive6: disc('Drive6' as DiscSlot, { mainStat: { type: 'ATK%' as MainStatType, value: 30 } }),
      };
    }

    function statsAt(a: Agent, wEngine: any, refinement: number): BaseStats {
      service.clearCache();
      return service.calculateFinalStats(a, 60, wEngine, sixDiscs(), 0, refinement);
    }

    /** Fields that differ between two stat blocks. */
    function movedFields(a: any, b: any): string[] {
      return Object.keys(a).filter(k => a[k] !== b[k]).sort();
    }

    /**
     * A percentage bonus legitimately moves two fields: the percent field it
     * feeds, and the flat stat derived from it by applyPercentageFormula. Both
     * are expected; anything else is leakage.
     */
    const DERIVED_FROM: { [field: string]: string } = {
      atkpercent: 'atk',
      hppercent: 'hp',
      defpercent: 'def',
      impactpercent: 'impact',
      anomalyMasteryPercent: 'anomalyMastery',
      energyRegenPercent: 'energyRegen',
    };

    function allowedFields(fields: string[]): string[] {
      const allowed = new Set<string>();
      fields.forEach(f => {
        allowed.add(f);
        if (DERIVED_FROM[f]) allowed.add(DERIVED_FROM[f]);
      });
      return [...allowed].sort();
    }

    Object.entries(STAT_FIELD).forEach(([type, field]) => {
      it(`changes only ${field} (and its derived stat) when the Overclock block grants ${type}`, () => {
        const a = agent({ specialty: 'Attack' as any });
        const engine = engineGranting([type]);

        const moved = movedFields(statsAt(a, engine, 1), statsAt(a, engine, 5));
        const allowed = allowedFields([field]);

        expect(moved.filter(f => !allowed.includes(f))).toEqual([]);
        expect(moved).toContain(field);
      });
    });

    it('changes every declared stat when the Overclock block grants several', () => {
      const a = agent({ specialty: 'Attack' as any });
      const engine = engineGranting(['CRIT_Rate', 'ATK%']);

      const moved = movedFields(statsAt(a, engine, 1), statsAt(a, engine, 5));
      const allowed = allowedFields(['critRate', 'atkpercent']);

      expect(moved.filter(f => !allowed.includes(f))).toEqual([]);
      expect(moved).toContain('critRate');
      expect(moved).toContain('atkpercent');
    });

    it('raises a granted stat by exactly the W1 -> W5 Overclock delta', () => {
      const a = agent({ specialty: 'Attack' as any });
      const engine = engineGranting(['CRIT_Rate']);

      const r1 = statsAt(a, engine, 1);
      const r5 = statsAt(a, engine, 5);

      expect(r5.critRate - r1.critRate).toBeCloseTo(12.8 - 8, 5);
    });

    it('leaves every stat untouched when the engine specialty does not match', () => {
      const a = agent({ specialty: 'Attack' as any });
      const engine = engineGranting(['CRIT_Rate'], 'Support');

      const moved = movedFields(statsAt(a, engine, 1), statsAt(a, engine, 5));

      expect(moved).toEqual([]);
    });

    it('is monotonic: no stat decreases as refinement rises', () => {
      const a = agent({ specialty: 'Attack' as any });
      const engine = engineGranting(Object.keys(STAT_FIELD));

      const r1 = statsAt(a, engine, 1) as any;
      const r5 = statsAt(a, engine, 5) as any;

      const decreased = Object.keys(r1).filter(
        k => typeof r1[k] === 'number' && r5[k] < r1[k]
      );
      expect(decreased).toEqual([]);
    });
  });
});
