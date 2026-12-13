import { TestBed } from '@angular/core/testing';
import { PLATFORM_ID } from '@angular/core';
import { DiscLoadoutService } from './disc-loadout.service';
import { DiscLoadout } from '../models/disc-loadout.model';
import { Disc, MainStatType, SubStatType } from '../models/disc.model';
import { DiscSlot } from '../models/agent.model';

/**
 * Loadouts are one shared list, usable on any agent, capped at MAX_LOADOUTS.
 * A list already over the cap (from before it existed) is kept as is; only
 * new loadouts are refused.
 */

const STORAGE_KEY = 'zzz-optimizer-disc-loadouts';

function disc(overrides: Partial<Disc> = {}): Disc {
  return {
    uid: 'disc-1',
    slot: 'Drive1' as DiscSlot,
    set: 'Woodpecker Electro',
    rarity: 'S',
    level: 15,
    mainStat: { type: 'HP' as MainStatType, value: 2200 },
    subStats: [{ type: 'CRIT_Rate' as SubStatType, value: 9.6 }],
    lock: false,
    ...overrides,
  };
}

function loadout(id: string, overrides: Partial<DiscLoadout> = {}): DiscLoadout {
  return {
    id,
    name: `Loadout ${id}`,
    equippedDiscs: { Drive1: disc() },
    createdAt: new Date('2026-01-01T00:00:00Z'),
    updatedAt: new Date('2026-01-01T00:00:00Z'),
    ...overrides,
  };
}

function seed(loadouts: any[]): void {
  localStorage.setItem(STORAGE_KEY, JSON.stringify(loadouts));
}

function createService(): DiscLoadoutService {
  TestBed.configureTestingModule({
    providers: [{ provide: PLATFORM_ID, useValue: 'browser' }],
  });
  return TestBed.inject(DiscLoadoutService);
}

function many(count: number, prefix = 'l'): DiscLoadout[] {
  return Array.from({ length: count }, (_, i) => loadout(`${prefix}${i}`));
}

describe('DiscLoadoutService', () => {
  beforeEach(() => localStorage.removeItem(STORAGE_KEY));
  afterEach(() => localStorage.removeItem(STORAGE_KEY));

  describe('shared list', () => {
    it('saves a loadout without tying it to an agent', () => {
      const service = createService();
      const saved = service.saveLoadout('Crit DPS', { Drive1: disc() });

      expect(saved).not.toBeNull();
      expect(saved!.agentId).toBeUndefined();
      expect(service.getAllLoadouts().length).toBe(1);
    });

    it('persists saved loadouts across a reload', () => {
      createService().saveLoadout('Crit DPS', { Drive1: disc() });
      const stored = JSON.parse(localStorage.getItem(STORAGE_KEY)!);

      expect(stored.length).toBe(1);
      expect(stored[0].name).toBe('Crit DPS');
    });

    it('loads old per-agent loadouts from every agent into one list', () => {
      seed([
        loadout('a', { agentId: 'ellen' }),
        loadout('b', { agentId: 'miyabi' }),
        loadout('c'),
      ]);
      const service = createService();

      expect(service.getAllLoadouts().map(l => l.id)).toEqual(['a', 'b', 'c']);
    });

    it('rejects a blank name', () => {
      const service = createService();

      expect(service.saveLoadout('   ', { Drive1: disc() })).toBeNull();
      expect(service.getAllLoadouts().length).toBe(0);
    });

    it('deletes a loadout', () => {
      seed([loadout('a'), loadout('b')]);
      const service = createService();

      expect(service.deleteLoadout('a')).toBeTrue();
      expect(service.getAllLoadouts().map(l => l.id)).toEqual(['b']);
    });
  });

  describe('limit', () => {
    it('allows saving up to MAX_LOADOUTS and no further', () => {
      seed(many(49));
      const service = createService();

      expect(service.getRemainingSlots()).toBe(1);
      expect(service.saveLoadout('Last one', { Drive1: disc() })).not.toBeNull();
      expect(service.canAddLoadout()).toBeFalse();
      expect(service.getRemainingSlots()).toBe(0);
      expect(service.saveLoadout('One too many', { Drive1: disc() })).toBeNull();
      expect(service.getAllLoadouts().length).toBe(service.MAX_LOADOUTS);
    });

    it('keeps a list already over the limit but blocks new saves', () => {
      seed(many(55));
      const service = createService();

      expect(service.getAllLoadouts().length).toBe(55);
      expect(service.getRemainingSlots()).toBe(0);
      expect(service.saveLoadout('New', { Drive1: disc() })).toBeNull();
      expect(service.getAllLoadouts().length).toBe(55);
    });

    it('allows saving again after deleting below the limit', () => {
      seed(many(50));
      const service = createService();

      service.deleteLoadout('l0');
      expect(service.canAddLoadout()).toBeTrue();
      expect(service.saveLoadout('Back in', { Drive1: disc() })).not.toBeNull();
    });
  });

  describe('importLoadoutList', () => {
    it('adds new loadouts until the limit, then skips the rest', () => {
      seed(many(48));
      const service = createService();

      const result = service.importLoadoutList(many(5, 'new'));

      expect(result).toEqual({ imported: 2, skipped: 3, saved: true });
      expect(service.getAllLoadouts().length).toBe(50);
    });

    it('lets an existing loadout be replaced even when the list is full', () => {
      seed(many(50));
      const service = createService();

      const result = service.importLoadoutList([loadout('l3', { name: 'Renamed' })]);

      expect(result).toEqual({ imported: 1, skipped: 0, saved: true });
      expect(service.getAllLoadouts().length).toBe(50);
      expect(service.getAllLoadouts().find(l => l.id === 'l3')!.name).toBe('Renamed');
    });

    it('accepts loadouts that still carry a legacy agentId', () => {
      const service = createService();

      const result = service.importLoadoutList([loadout('old', { agentId: 'ellen' })]);

      expect(result.imported).toBe(1);
    });

    it('writes storage once for the whole batch', () => {
      const service = createService();
      const setItem = spyOn(localStorage, 'setItem').and.callThrough();

      service.importLoadoutList(many(10));

      expect(setItem.calls.count()).toBe(1);
    });

    it('does not write storage when everything was skipped', () => {
      seed(many(50));
      const service = createService();
      const setItem = spyOn(localStorage, 'setItem').and.callThrough();

      const result = service.importLoadoutList(many(3, 'new'));

      expect(result).toEqual({ imported: 0, skipped: 3, saved: true });
      expect(setItem).not.toHaveBeenCalled();
    });
  });

  describe('dates', () => {
    it('turns stored date strings back into Dates', () => {
      seed([loadout('a')]);
      const service = createService();
      const createdAt = service.getAllLoadouts()[0].createdAt;

      expect(createdAt instanceof Date).toBeTrue();
      expect(createdAt.toISOString()).toBe('2026-01-01T00:00:00.000Z');
    });

    it('falls back to a valid date when one is missing or unreadable', () => {
      seed([{ ...loadout('a'), createdAt: undefined, updatedAt: 'not a date' }]);
      const service = createService();
      const { createdAt, updatedAt } = service.getAllLoadouts()[0];

      expect(isNaN(createdAt.getTime())).toBeFalse();
      expect(isNaN(updatedAt.getTime())).toBeFalse();
    });
  });

  describe('validateLoadout', () => {
    it('reports which slots are missing from the inventory', () => {
      const service = createService();
      const l = loadout('a', {
        equippedDiscs: { Drive1: disc({ uid: 'have' }), Drive2: disc({ uid: 'gone', slot: 'Drive2' as DiscSlot }) },
      });

      const result = service.validateLoadout(l, [disc({ uid: 'have' })]);

      expect(result.isValid).toBeFalse();
      expect(result.availableSlots).toEqual(['Drive1']);
      expect(result.missingSlots).toEqual(['Drive2']);
    });
  });
});
