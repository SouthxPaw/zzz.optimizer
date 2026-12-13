import { TestBed } from '@angular/core/testing';
import { PLATFORM_ID } from '@angular/core';
import { BuildService, AgentBuild } from './build.service';
import { DbService } from './db.service';
import { StatCalculatorService } from './stat-calculator.service';
import { ScoringService } from './scoring.service';
import { DiscService } from './disc.service';
import { Disc, MainStatType, SubStatType } from '../models/disc.model';
import { DiscSlot } from '../models/agent.model';
import { BehaviorSubject } from 'rxjs';

/**
 * These specs cover how a build's equipped discs are persisted.
 *
 * DiscService owns the disc inventory. Builds used to persist whole copies of
 * their equipped discs, which let the two drift apart - a disc edited in one
 * place would score against stale data in the other, and the rating changed on
 * reload without the build changing. Builds now persist only disc uids and
 * resolve them from the inventory.
 */

const STORAGE_KEY = 'zzz-optimizer-builds';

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

function storedBuild(overrides: any = {}): any {
  return {
    id: 'build-1',
    agentId: '1601',
    name: 'Sunbringer',
    element: 'Fire',
    specialty: 'Armorer',
    level: 60,
    mindscapeLevel: 0,
    wEngineRefinement: 1,
    equippedDiscs: {},
    calculatedStats: {},
    score: 0,
    createdAt: new Date(),
    updatedAt: new Date(),
    ...overrides,
  };
}

describe('BuildService disc persistence', () => {
  let service: BuildService;
  let discsSubject: BehaviorSubject<Disc[]>;
  let inventory: Disc[];

  function makeService(): BuildService {
    return TestBed.inject(BuildService);
  }

  beforeEach(() => {
    spyOn(console, 'error');
    localStorage.clear();
    inventory = [];
    discsSubject = new BehaviorSubject<Disc[]>([]);

    const discServiceStub = {
      discs$: discsSubject.asObservable(),
      getDiscById: (uid: string) => inventory.find(d => d.uid === uid),
    };

    TestBed.configureTestingModule({
      providers: [
        BuildService,
        { provide: DbService, useValue: {} },
        { provide: StatCalculatorService, useValue: { clearCache: () => {} } },
        { provide: ScoringService, useValue: {} },
        { provide: DiscService, useValue: discServiceStub },
        { provide: PLATFORM_ID, useValue: 'browser' },
      ],
    });
  });

  afterEach(() => {
    localStorage.clear();
  });

  describe('reloading', () => {
    let current: AgentBuild[];

    function watch(svc: BuildService): void {
      svc.builds$.subscribe(b => (current = b));
    }

    it('reports success when builds load', async () => {
      localStorage.setItem(STORAGE_KEY, JSON.stringify([storedBuild()]));
      service = makeService();
      watch(service);

      expect(await service.loadBuilds()).toBeTrue();
      expect(current.map(b => b.id)).toEqual(['build-1']);
    });

    it('reports failure when stored builds cannot be read', async () => {
      service = makeService();
      localStorage.setItem(STORAGE_KEY, '{ not json');

      expect(await service.loadBuilds()).toBeFalse();
    });

    it('keeps the builds on screen when a reload fails', async () => {
      localStorage.setItem(STORAGE_KEY, JSON.stringify([storedBuild()]));
      service = makeService();
      watch(service);
      await service.loadBuilds();

      localStorage.setItem(STORAGE_KEY, '{ not json');
      await service.loadBuilds();

      expect(current.map(b => b.id)).toEqual(['build-1']);
    });

    it('starts with no builds when storage cannot be read at startup', async () => {
      localStorage.setItem(STORAGE_KEY, '{ not json');
      service = makeService();
      watch(service);
      await service.loadBuilds();

      expect(current).toEqual([]);
    });
  });

  describe('persisted shape', () => {
    it('writes a uid map for the equipped discs', async () => {
      const equipped = disc({ uid: 'abc' });
      localStorage.setItem(STORAGE_KEY, JSON.stringify([
        storedBuild({ equippedDiscs: { Drive1: equipped } }),
      ]));
      inventory = [equipped];

      service = makeService();
      await service.loadBuilds();

      const written = JSON.parse(localStorage.getItem(STORAGE_KEY)!);
      expect(written[0].equippedDiscUids).toEqual({ Drive1: 'abc' });
    });

    /**
     * The uid map is what hydration reads, but an embedded copy is kept beside
     * it so a slot is never silently emptied when the inventory has not loaded
     * or the disc was deleted.
     */
    it('keeps an embedded fallback copy alongside the uids', async () => {
      const equipped = disc({ uid: 'abc' });
      localStorage.setItem(STORAGE_KEY, JSON.stringify([
        storedBuild({ equippedDiscs: { Drive1: equipped } }),
      ]));
      inventory = [equipped];

      service = makeService();
      await service.loadBuilds();

      const written = JSON.parse(localStorage.getItem(STORAGE_KEY)!);
      expect(written[0].equippedDiscs.Drive1.uid).toBe('abc');
    });
  });

  describe('hydration from the inventory', () => {
    it('resolves equipped discs from the inventory, not the stored copy', async () => {
      // The stored copy is stale: it still has the pre-fix typeless substat.
      const stale = disc({ uid: 'abc', subStats: [{ type: '' as SubStatType, value: 112 }] });
      const current = disc({ uid: 'abc', subStats: [{ type: 'HP' as SubStatType, value: 112 }] });

      localStorage.setItem(STORAGE_KEY, JSON.stringify([
        storedBuild({ equippedDiscUids: { Drive1: 'abc' }, equippedDiscs: { Drive1: stale } }),
      ]));
      inventory = [current];

      service = makeService();
      await service.loadBuilds();

      const build = service.getBuildById('build-1')!;
      expect(build.equippedDiscs['Drive1'].subStats).toEqual([
        { type: 'HP' as SubStatType, value: 112 },
      ]);
    });

    it('re-resolves equipped discs when the inventory emits', async () => {
      const equipped = disc({ uid: 'abc' });
      localStorage.setItem(STORAGE_KEY, JSON.stringify([
        storedBuild({ equippedDiscUids: { Drive1: 'abc' }, equippedDiscs: { Drive1: equipped } }),
      ]));

      service = makeService();
      await service.loadBuilds();

      // Inventory arrives late (IndexedDB is async) with an edited disc.
      const edited = disc({ uid: 'abc', mainStat: { type: 'HP' as MainStatType, value: 3000 } });
      inventory = [edited];
      discsSubject.next(inventory);

      expect(service.getBuildById('build-1')!.equippedDiscs['Drive1'].mainStat.value).toBe(3000);
    });

    it('ignores the initial empty inventory emission', async () => {
      const equipped = disc({ uid: 'abc' });
      localStorage.setItem(STORAGE_KEY, JSON.stringify([
        storedBuild({ equippedDiscUids: { Drive1: 'abc' }, equippedDiscs: { Drive1: equipped } }),
      ]));

      service = makeService();
      await service.loadBuilds();

      discsSubject.next([]);

      // The embedded fallback must survive until real inventory loads.
      expect(service.getBuildById('build-1')!.equippedDiscs['Drive1']).toBeTruthy();
    });
  });

  describe('backwards compatibility', () => {
    it('migrates a pre-migration build that has no uid map', async () => {
      const equipped = disc({ uid: 'legacy-1' });
      localStorage.setItem(STORAGE_KEY, JSON.stringify([
        storedBuild({ equippedDiscs: { Drive1: equipped } }),
      ]));
      inventory = [equipped];

      service = makeService();
      await service.loadBuilds();

      const build = service.getBuildById('build-1')!;
      expect(build.equippedDiscs['Drive1'].uid).toBe('legacy-1');
      expect(build.equippedDiscUids).toEqual({ Drive1: 'legacy-1' });
    });

    it('keeps the embedded disc when it is missing from the inventory', async () => {
      // A disc deleted from inventory should not silently empty the slot.
      const orphan = disc({ uid: 'gone' });
      localStorage.setItem(STORAGE_KEY, JSON.stringify([
        storedBuild({ equippedDiscUids: { Drive1: 'gone' }, equippedDiscs: { Drive1: orphan } }),
      ]));
      inventory = [];

      service = makeService();
      await service.loadBuilds();

      expect(service.getBuildById('build-1')!.equippedDiscs['Drive1'].uid).toBe('gone');
    });

    it('strips substats saved without a stat type', async () => {
      const corrupt = disc({
        uid: 'abc',
        subStats: [
          { type: 'CRIT_Rate' as SubStatType, value: 9.6 },
          { type: '' as SubStatType, value: 112 },
        ],
      });
      localStorage.setItem(STORAGE_KEY, JSON.stringify([
        storedBuild({ equippedDiscs: { Drive1: corrupt } }),
      ]));
      inventory = [];

      service = makeService();
      await service.loadBuilds();

      const subs = service.getBuildById('build-1')!.equippedDiscs['Drive1'].subStats;
      expect(subs.length).toBe(1);
      expect(subs[0].type).toBe('CRIT_Rate' as SubStatType);
    });

    it('handles a build with no equipped discs', async () => {
      localStorage.setItem(STORAGE_KEY, JSON.stringify([storedBuild()]));

      service = makeService();
      await service.loadBuilds();

      expect(service.getBuildById('build-1')!.equippedDiscs).toEqual({});
    });
  });
});
